"""mitmproxy addon for the egress proxy that every run container goes out through.

It blocks executable downloads, rate-limits each client IP, passes the model gateway untouched, and writes
one JSONL line per request and per CONNECT. The package registries (pypi.org, files.pythonhosted.org,
registry.npmjs.org, registry.yarnpkg.com, proxy.golang.org, sum.golang.org, crates.io, index.crates.io,
static.crates.io) pass, but only for downloads that
parse as a package (ecosystem, name, version). Each is checked against the malicious package index
(MALICIOUS_INDEX) and logged with the package, the verdict and the run. A download that cannot be checked
(no index loaded, or a path that does not parse) is refused. On the gateway host only paths under
`/gateway/v1/` pass; every other path there (the rest of the control-plane API) is refused with a 403.

Internal destinations are refused: run and fleet containers (`run-*`, `runnet-*`, `scrutifai-*`), names
that are not public (one label, `localhost`, `*.internal`, `*.local`), and every address that is not
globally routable (private, loopback, link-local, shared, reserved). The gateway is the one exception.
The name is checked on CONNECT and on each request.

Direct mode (UPSTREAM_PROXY unset): the `server_connect` hook then resolves the name itself, refuses the
connection if any address is internal, and pins the connection to the checked address, so a DNS answer
that changes between the check and the connect cannot reach an internal host. Requests inside a CONNECT
tunnel take their host from that pinned connection, so the request checks map the pinned address back
to the name.

Upstream mode (UPSTREAM_PROXY set): mitmproxy opens its own server connection to the upstream proxy, so
`server_connect` sees the upstream's address, never the destination. Exactly that host and port is
exempt from the internal check, even when it is dotless or private. The CONNECT and request hooks
resolve the destination name themselves and refuse it if any address is internal. The upstream resolves
the name again when it connects, so the connection cannot be pinned: a DNS answer that changes between
the two lookups is not caught here, and the upstream host must not have internal destinations of its
own worth reaching. Gateway flows do not use the upstream: the request hook gives them a server
connection without `via`, so they connect directly (and `server_connect` exempts the gateway), and
`AfterBuiltins` removes the upstream credentials that mitmproxy's upstream_auth addon added to them.
A CONNECT to the gateway still opens mitmproxy's eager tunnel through the upstream (the default
`connection_strategy=eager`); the requests inside it connect directly.

Raw ssh: the one raw TCP exception. A tunnel (CONNECT, already checked by `http_connect`) to one of
SSH_ENDPOINTS (the git hosts' ssh-over-443 endpoints) whose client sends an `SSH-` banner is relayed untouched
by `next_layer`. TLS to those hosts, and an ssh banner to any other host, stay on the HTTP path.

Every decision uses the destination mitmproxy actually connects to (`flow.request.host`/`port`), never
the client-controlled Host header alone. A Host header that does not name the destination is blocked.
Every hook fails closed: if it raises (or the log write fails), the flow is refused with a 403 or killed.

Env: MALICIOUS_INDEX (default /data/malicious-index.json), GATEWAY_HOST (host[:port], `/gateway/v1/` paths pass unfiltered and unlimited), PROXY_RATE_PER_MIN (default 600), PROXY_HOSTS_PER_MIN (default 300), PROXY_IP_HOSTS_PER_MIN (default 30),
PROXY_MAX_REQUEST_BYTES (default 256 MiB), EGRESS_LOG (default /logs/egress.jsonl), UPSTREAM_PROXY
(`http://host:port`, the same value run.sh passes to `--mode upstream:`).
run.sh sets --set stream_large_bodies=16m (STREAM_BYTES) and --set rawtcp=false.
"""
import asyncio
import collections
import functools
import inspect
import io
import ipaddress
import json
import os
import re
import socket
import threading
import time
import zlib
from urllib.parse import unquote

import brotli
import zstandard
from mitmproxy import connection, ctx, http
from mitmproxy.net import server_spec
from mitmproxy.proxy import layers

try:
    from proxy import pkgcheck  # tests: the repo root is on the path
except ImportError:
    import pkgcheck  # mitmdump -s /opt/egress/filter.py puts the script's folder on the path

BLOCKED_EXTENSIONS = (".exe", ".msi", ".deb", ".rpm", ".apk", ".appimage", ".sh", ".run", ".bin", ".whl",
                      ".jar", ".dmg", ".tgz", ".gem", ".crate", ".nupkg")
BLOCKED_TYPES = {"application/x-executable", "application/x-msdownload", "application/vnd.debian.binary-package",
                 "application/x-sh", "application/java-archive"}
BLOCKED_MAGIC = ((b"\x7fELF", "ELF"), (b"MZ", "MZ"))
# Matched with their subdomains.
BLOCKED_HOSTS = ("test.pypi.org", "test-files.pythonhosted.org", "deb.debian.org", "security.debian.org",
                 "ftp.debian.org", "objects.githubusercontent.com", "release-assets.githubusercontent.com")
# Crypto mining pools and browser miners (free computers draw mining), matched with their subdomains, and words that
# mark one in any label of a name (pool.supportxmr.com, xmr-eu1.nanopool.org, stratum.example).
MINING_HOSTS = ("nanopool.org", "supportxmr.com", "minexmr.com", "moneroocean.stream", "hashvault.pro", "c3pool.com",
                "2miners.com", "f2pool.com", "ethermine.org", "herominers.com", "unmineable.com", "nicehash.com",
                "xmrpool.eu", "mining-dutch.nl", "zpool.ca", "zergpool.com", "prohashing.com", "miningpoolhub.com",
                "viabtc.com", "antpool.com", "poolin.com", "slushpool.com", "braiins.com", "kryptex.network",
                "woolypooly.com", "flockpool.com", "hiveon.net", "coinhive.com", "coin-hive.com", "crypto-loot.com",
                "webminepool.com", "minero.cc", "xmrig.com", "gulf.moneroocean.stream", "p2pool.io", "kano.is",
                "solopool.org", "rplant.xyz", "mining4people.com", "ezil.me", "binance-pool.com", "emcd.io")
MINING_WORDS = ("xmr", "monero", "stratum", "cryptonight", "randomx", "nicehash", "coinhive", "miningpool")
# Plain HTTP and CONNECT both go only to the web ports: no SMTP (25, 465, 587), no IRC, no stratum, no raw TCP.
CONNECT_PORTS = {80, 443}
# The only raw TCP allowed: the git hosts' ssh endpoints on port 443 (the image's ssh config uses the same three).
SSH_ENDPOINTS = frozenset({("ssh.github.com", 443), ("altssh.gitlab.com", 443), ("altssh.bitbucket.org", 443)})
INTERNAL_PREFIXES = ("run-", "runnet-", "scrutifai-")
INTERNAL_SUFFIXES = (".internal", ".local", ".localhost")
WINDOW_SECONDS = 60.0
STREAM_BYTES = 16 * 1024 * 1024  # bodies above this (or of unknown length) stream instead of buffering
HOLD_BYTES = 256 * 1024          # a streamed body is held back until its first bytes are checked
MAGIC_BYTES = 4

BLOCKED = "scrutifai_blocked"
LOGGED = "scrutifai_logged"
GATEWAY = "scrutifai_gateway"
SENT_BYTES = "scrutifai_bytes"
PINNED = "scrutifai_pinned"  # attribute on a pinned server connection: (checked address, name it was resolved from)
PACKAGE = "scrutifai_package"  # flow metadata: {"ecosystem", "name", "version"} of a package download
DEFAULT_INDEX = "/data/malicious-index.json"
RUN_CACHE_SECONDS = 60.0
RUN_LOOKUP_SECONDS = 1.0
DIRECT = "scrutifai_direct"  # a gateway flow taken off the upstream in upstream mode


def split_hostport(value: str) -> tuple[str, int | None]:
    """'host', 'host:port', '[v6]' or '[v6]:port' -> (lowercase host, port or None). ValueError if malformed."""
    v = value.strip().lower()
    port: str | None = None
    if v.startswith("["):
        end = v.find("]")
        if end < 0:
            raise ValueError(f"malformed host {value!r}")
        host, rest = v[1:end], v[end + 1:]
        if rest:
            if not rest.startswith(":"):
                raise ValueError(f"malformed host {value!r}")
            port = rest[1:]
    elif v.count(":") == 1:
        host, port = v.split(":")
    else:
        host = v  # a name, an IPv4 address, or a bare IPv6 address
    host = host.rstrip(".")
    if not host or any(c in host for c in "[]/@\\?# \t"):
        raise ValueError(f"malformed host {value!r}")
    if port is None:
        return host, None
    if not port.isdigit() or not 0 < int(port) < 65536:
        raise ValueError(f"malformed port in {value!r}")
    return host, int(port)


def _norm(host: str) -> str:
    return host.strip().lower().rstrip(".")


def blocked_host(host: str) -> str | None:
    for h in BLOCKED_HOSTS:
        if host == h or host.endswith("." + h):
            return h
    return None


def mining_host(host: str) -> str | None:
    """Why `host` (normalized) looks like a crypto mining pool, or None."""
    for h in MINING_HOSTS:
        if host == h or host.endswith("." + h):
            return h
    for label in host.replace("-", ".").split("."):
        for word in MINING_WORDS:
            if word in label:
                return word
    return None


def internal_address(addr: str) -> bool:
    """True unless `addr` is a globally routable unicast IP. Raises ValueError if it is not an IP."""
    ip = ipaddress.ip_address(addr.split("%", 1)[0])
    if ip.version == 6 and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return not ip.is_global or ip.is_multicast


def _is_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host.split("%", 1)[0])
        return True
    except ValueError:
        return False


def internal_host(host: str) -> str | None:
    """Why `host` (normalized) is an internal destination, or None."""
    try:
        if internal_address(host):
            return f"address {host} is internal"
        return None
    except ValueError:
        pass  # a name
    if host == "localhost" or "." not in host:
        return f"host {host} is not a public name"
    if host.startswith(INTERNAL_PREFIXES) or host.endswith(INTERNAL_SUFFIXES):
        return f"host {host} is internal"
    return None


async def _getaddrinfo(host: str, port: int) -> list[str]:
    infos = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
    return [info[4][0] for info in infos]


def blocked_extension(path: str) -> str | None:
    """The blocked extension the URL path ends in. Query, fragment, ;params, %-escapes and a trailing / are handled."""
    path = path.split("#", 1)[0].split("?", 1)[0]
    path = "/".join(unquote(seg.split(";", 1)[0]) for seg in path.split("/"))
    path = path.rstrip("/").lower()
    for ext in BLOCKED_EXTENSIONS:
        if path.endswith(ext):
            return ext
    return None


GATEWAY_PREFIX = "/gateway/v1/"


def gateway_path(path: str) -> bool:
    """True if a request path (with query) is under GATEWAY_PREFIX, with no dot segments or backslashes, raw
    or %-escaped, that could make the server resolve it elsewhere."""
    path = path.split("#", 1)[0].split("?", 1)[0]
    if not path.startswith(GATEWAY_PREFIX):
        return False
    decoded = unquote(path)
    if "\\" in decoded or not decoded.startswith(GATEWAY_PREFIX):
        return False
    return not any(seg in (".", "..") for seg in decoded.split("/"))


class Prefix:
    """Decodes only the first MAGIC_BYTES of a (possibly compressed) body, so a compression bomb costs nothing."""

    def __init__(self, encoding: str | None) -> None:
        enc = (encoding or "").strip().lower()
        self.raw = bytearray()
        self.out = b""
        self.error: str | None = None
        self.kind = enc
        if enc in ("", "identity", "none"):
            self.kind = "identity"
        elif enc in ("gzip", "x-gzip"):
            self._z = zlib.decompressobj(16 + zlib.MAX_WBITS)
        elif enc == "deflate":
            self._z = zlib.decompressobj(zlib.MAX_WBITS)
        elif enc == "br":
            self._br = brotli.Decompressor()
        elif enc != "zstd":
            self.error = f"unsupported content-encoding {enc}"

    def feed(self, data: bytes) -> None:
        if self.error or len(self.out) >= MAGIC_BYTES or not data:
            return
        self.raw += data
        need = MAGIC_BYTES - len(self.out)
        try:
            if self.kind == "identity":
                self.out = bytes(self.raw[:MAGIC_BYTES])
            elif self.kind in ("gzip", "x-gzip", "deflate"):
                try:
                    self.out += self._z.decompress(self._z.unconsumed_tail + data, need)
                except zlib.error:
                    if self.kind != "deflate" or self.out:
                        raise
                    # "deflate" is often sent without the zlib wrapper: retry as a raw stream.
                    self.kind = "deflate-raw"
                    self._z = zlib.decompressobj(-zlib.MAX_WBITS)
                    self.out = self._z.decompress(bytes(self.raw), MAGIC_BYTES)
            elif self.kind == "deflate-raw":
                self.out += self._z.decompress(self._z.unconsumed_tail + data, need)
            elif self.kind == "br":
                # brotli has no output limit, so feed small slices; one call yields at most one meta-block.
                for i in range(0, len(data), 16):
                    self.out += self._br.process(data[i:i + 16])
                    if len(self.out) >= MAGIC_BYTES:
                        break
            elif self.kind == "zstd":
                self.out = zstandard.ZstdDecompressor().stream_reader(io.BytesIO(bytes(self.raw))).read(MAGIC_BYTES)
        except Exception as e:  # corrupt data
            self.error = f"undecodable {self.kind} body: {type(e).__name__}"
        self.out = self.out[:MAGIC_BYTES]

    def decide(self, final: bool) -> str | None:
        """None: need more bytes. "pass": not an executable. Anything else: the block reason."""
        if self.error:
            return self.error
        if len(self.out) >= MAGIC_BYTES or final:
            for magic, name in BLOCKED_MAGIC:
                if self.out.startswith(magic):
                    return f"executable file content ({name})"
            if final and self.raw and not self.out and self.kind != "identity":
                return f"undecodable {self.kind} body: no output"
            return "pass"
        if len(self.raw) >= HOLD_BYTES:
            return f"undecodable {self.kind} body: no output after {HOLD_BYTES} bytes"
        return None


def _block_response(status: int, reason: str) -> http.Response:
    return http.Response.make(status, f"Blocked by ScrutifAI egress proxy: {reason}\n",
                              {"content-type": "text/plain; charset=utf-8"})


class _Swallow:
    """Stream callable for a response replaced by a block page: drop the server's bytes, send the page once."""

    def __init__(self, body: bytes) -> None:
        self.body = body

    def __call__(self, chunk: bytes) -> bytes:
        if chunk == b"" and self.body is not None:
            body, self.body = self.body, None
            return body
        return b""


def _hook(phase: str):
    """Run a hook; on any exception refuse the flow instead of letting mitmproxy forward it."""
    def wrap(fn):
        @functools.wraps(fn)
        def run(self, flow, *args):
            try:
                return fn(self, flow, *args)
            except Exception as e:
                self._fail(flow, phase, f"proxy error ({type(e).__name__})")
        return run
    return wrap


class AfterBuiltins:
    """Added at the end of the addon chain in upstream mode, so its hooks run after mitmproxy's built-ins.
    upstream_auth adds the upstream's Proxy-Authorization to every plain-HTTP request in upstream mode; a
    gateway flow connects directly, so the upstream's credentials are removed before they reach the gateway."""

    def requestheaders(self, flow: http.HTTPFlow) -> None:
        if flow.metadata.get(DIRECT):
            flow.request.headers.pop("proxy-authorization", None)


def _reverse_name(ip: str) -> str | None:
    try:
        return socket.gethostbyaddr(ip)[0]
    except Exception:
        return None


class Filter:
    def __init__(self, gateway_host: str | None = None, rate_per_min: int | None = None,
                 log_path: str | None = None, clock=time.monotonic, max_request_bytes: int | None = None,
                 resolve=_getaddrinfo, upstream_proxy: str | None = None, hosts_per_min: int | None = None,
                 ip_hosts_per_min: int | None = None, malicious_index: str | None = None,
                 reverse=_reverse_name) -> None:
        gw = gateway_host if gateway_host is not None else os.environ.get("GATEWAY_HOST", "")
        self.gateway_host, self.gateway_port = split_hostport(gw) if gw.strip() else ("", None)
        up = upstream_proxy if upstream_proxy is not None else os.environ.get("UPSTREAM_PROXY", "")
        self.upstream: tuple[str, int] | None = None
        if up.strip():
            _, (host, port) = server_spec.parse(up.strip(), "http")  # parsed as mitmproxy parses it
            self.upstream = (_norm(host), port)
        self.rate_per_min = int(rate_per_min if rate_per_min is not None
                                else os.environ.get("PROXY_RATE_PER_MIN", "600"))
        # Scanning: new destinations a client may reach in a minute (names, and bare IP addresses, which a browser
        # rarely uses). A destination it already reached in the last minute does not count again.
        self.hosts_per_min = int(hosts_per_min if hosts_per_min is not None
                                 else os.environ.get("PROXY_HOSTS_PER_MIN", "300"))
        self.ip_hosts_per_min = int(ip_hosts_per_min if ip_hosts_per_min is not None
                                    else os.environ.get("PROXY_IP_HOSTS_PER_MIN", "30"))
        self._dests: dict[str, dict[str, float]] = collections.defaultdict(dict)
        self.max_request_bytes = int(max_request_bytes if max_request_bytes is not None
                                     else os.environ.get("PROXY_MAX_REQUEST_BYTES", str(256 * 1024 * 1024)))
        self.log_path = log_path or os.environ.get("EGRESS_LOG", "/logs/egress.jsonl")
        self.clock = clock
        self.resolve = resolve  # async (host, port) -> list of IP strings
        self._seen: dict[str, collections.deque] = collections.defaultdict(collections.deque)
        self._lock = threading.Lock()
        self._idx_lock = threading.Lock()
        self.after_builtins: AfterBuiltins | None = None
        self.index_path = malicious_index or os.environ.get("MALICIOUS_INDEX") or DEFAULT_INDEX
        self.reverse = reverse  # sync (ip) -> name or None, called in a worker thread
        self._idx: pkgcheck.Index | None = None
        self._idx_mtime: float | None = None
        self._idx_checked: float | None = None
        self._runs: dict[str, tuple[float, str | None]] = {}

    # mitmproxy hooks

    def running(self) -> None:
        if self.upstream is not None and self.after_builtins is None:
            self.after_builtins = AfterBuiltins()
            ctx.master.addons.add(self.after_builtins)  # the end of the chain, after upstream_auth

    @_hook("connect")
    def http_connect(self, flow: http.HTTPFlow) -> None:
        host, port = _norm(flow.request.host), flow.request.port
        if self._gateway_port_ok(host, port, None):
            flow.metadata[GATEWAY] = True
            self._log(flow, status=200)
            return
        reason, status = self._common_reason(flow, host)
        if not reason and port not in CONNECT_PORTS:
            reason, status = f"CONNECT to port {port} is not allowed", 403
        if reason:
            self._refuse_request(flow, status, reason)
            return
        if self.upstream is not None:
            return self._resolve_then(flow, "connect", host, port, lambda: self._log(flow, status=200))
        self._log(flow, status=200)

    def next_layer(self, nextlayer) -> None:
        """Relay raw ssh to SSH_ENDPOINTS. Script addons run after mitmproxy's NextLayer, so this assignment wins.
        Any error leaves the layer as it was: ssh does not work over the HTTP layer, so that fails closed."""
        try:
            server = nextlayer.context.server
            pinned = getattr(server, PINNED, None)
            host = pinned[1] if pinned else _norm(server.address[0])
            if (host, server.address[1]) in SSH_ENDPOINTS:
                data = nextlayer.data_client()
                if data.startswith(b"SSH-"):
                    nextlayer.layer = layers.TCPLayer(nextlayer.context, ignore=True)
                elif b"SSH-".startswith(data):
                    # Banner not complete yet (the hook can fire on a short first segment): clearing the layer
                    # makes mitmproxy ask again on the next client data instead of locking in HttpLayer.
                    nextlayer.layer = None
        except Exception:
            pass

    @_hook("request")
    def requestheaders(self, flow: http.HTTPFlow):
        if self._dest_host(flow) in pkgcheck.REGISTRY_HOSTS and not self._run_cached(self._client(flow)):
            return self._warm_then(flow)  # the reverse lookup runs off the event loop before the log line needs it
        return self._request_checks(flow)

    @staticmethod
    def _dest_host(flow: http.HTTPFlow) -> str:
        """The request's destination name. Inside a CONNECT tunnel the request host is the address server_connect
        pinned, so it maps back to the name that address was resolved from."""
        host = _norm(flow.request.host)
        pinned = getattr(flow.server_conn, PINNED, None)
        if pinned and host == pinned[0]:
            host = pinned[1]
        return host

    async def _warm_then(self, flow: http.HTTPFlow) -> None:
        try:
            await self._warm_run(self._client(flow))
            result = self._request_checks(flow)
            if inspect.isawaitable(result):
                await result
        except Exception as e:
            self._fail(flow, "request", f"proxy error ({type(e).__name__})")

    def _request_checks(self, flow: http.HTTPFlow):
        req = flow.request
        if self._is_gateway(flow):
            if not gateway_path(req.path):
                # Only the model gateway passes. The rest of the control-plane API on that host is refused.
                self._refuse_request(flow, 403, f"path {req.path[:200]} on the gateway host is not allowed")
                return
            flow.metadata[GATEWAY] = True
            if flow.server_conn.via is not None:
                # Upstream mode: connect to the gateway directly. A new connection object, because the
                # current one is shared with the client connection's other requests, which keep the upstream.
                flow.server_conn = connection.Server(address=flow.server_conn.address)
                flow.metadata[DIRECT] = True
                if not (req.is_http2 or req.is_http3):
                    req.authority = ""  # origin-form, as mitmproxy sends it in regular mode
            req.stream = True
            return
        host = self._dest_host(flow)
        reason, status = self._common_reason(flow, host)
        if not reason:
            reason, status = self._request_reason(flow, host)
        if reason:
            self._refuse_request(flow, status, reason)
            return
        if self.upstream is not None:
            return self._resolve_then(flow, "request", host, req.port,
                                      lambda: setattr(req, "stream", self._request_counter(flow)))
        req.stream = self._request_counter(flow)

    @_hook("response_headers")
    def responseheaders(self, flow: http.HTTPFlow) -> None:
        if flow.metadata.get(BLOCKED):
            return
        resp = flow.response
        if flow.metadata.get(GATEWAY):
            resp.stream = True  # model replies stream token by token
            return
        reason = self._type_reason(resp)
        if reason:
            self._refuse_response(flow, reason)
            return
        if resp.stream or "content-length" not in resp.headers:
            # Large or of unknown length: stream it, holding back the first bytes until they are checked.
            resp.stream = self._magic_guard(flow)

    @_hook("response")
    def response(self, flow: http.HTTPFlow) -> None:
        reason = flow.metadata.get(BLOCKED)
        if reason:
            # The body may have been replaced by the server's while it was read: put the block page back.
            status = flow.response.status_code if flow.response is not None else 403
            flow.response = _block_response(status if status in (403, 413, 429) else 403, reason)
            self._log(flow)
            return
        if not flow.metadata.get(GATEWAY) and not callable(flow.response.stream):
            reason = self._type_reason(flow.response) or self._body_reason(flow.response)
            if reason:
                self._refuse_response(flow, reason)
                flow.response = _block_response(403, reason)
                return
        self._log(flow)

    @_hook("error")
    def error(self, flow: http.HTTPFlow) -> None:
        self._log(flow)

    async def server_connect(self, data) -> None:
        """Refuse a server connection to an internal address, and pin it to the address that was checked."""
        server = data.server
        try:
            if not server.address:
                return
            host, port = server.address
            name = _norm(host)
            if self._gateway_port_ok(name, port, None) or (name, port) == self.upstream:
                return
            reason = internal_host(name)
            if reason:
                server.error = reason
                return
            addrs, reason = await self._resolved(name, port)
            if reason:
                server.error = reason
                return
            server.address = (addrs[0], port)
            setattr(server, PINNED, (addrs[0], name))
        except Exception as e:  # fail closed
            server.error = f"proxy error ({type(e).__name__})"

    async def _resolved(self, name: str, port: int) -> tuple[list[str], str | None]:
        """Resolve a public-looking name: (addresses, None), or ([], why it is refused)."""
        addrs = await self.resolve(name, port)
        if not addrs:
            return [], f"host {name} does not resolve"
        for addr in addrs:
            if internal_address(addr):
                return [], f"host {name} resolves to internal address {addr}"
        return addrs, None

    async def _resolve_then(self, flow: http.HTTPFlow, phase: str, host: str, port: int, allow) -> None:
        """Upstream mode: refuse a destination name that resolves to an internal address, else call allow().
        mitmproxy awaits the coroutine a sync hook returns, so the flow waits for the lookup."""
        try:
            if not _is_ip(host):  # an IP literal was already checked by internal_host
                _, reason = await self._resolved(host, port)
                if reason:
                    self._refuse_request(flow, 403, reason)
                    return
            allow()
        except Exception as e:
            self._fail(flow, phase, f"proxy error ({type(e).__name__})")

    # decisions

    def _gateway_port_ok(self, host: str, port: int, scheme: str | None) -> bool:
        if not self.gateway_host or host != self.gateway_host:
            return False
        if self.gateway_port is not None:
            return port == self.gateway_port
        if scheme is None:  # CONNECT: the default port of either scheme
            return port in CONNECT_PORTS
        return port == (443 if scheme == "https" else 80)

    def _is_gateway(self, flow: http.HTTPFlow) -> bool:
        req = flow.request
        if not self._gateway_port_ok(_norm(req.host), req.port, req.scheme):
            return False
        header = req.host_header
        if header is None:
            return True
        try:
            return split_hostport(header)[0] == self.gateway_host
        except ValueError:
            return False

    def _common_reason(self, flow: http.HTTPFlow, host: str) -> tuple[str | None, int]:
        """Checks shared by CONNECT and requests: rate limit, then the destination host."""
        if not self._allow(self._client(flow)):
            return f"rate limit of {self.rate_per_min} requests per minute reached", 429
        h = blocked_host(host)
        if h:
            return f"host {host} is a package registry or download host ({h})", 403
        reason = internal_host(host)
        if reason:
            return reason, 403
        m = mining_host(host)
        if m:
            return f"host {host} looks like a crypto mining pool ({m})", 403
        if not self._new_destination_ok(self._client(flow), host):
            return "too many different destinations in a minute (this looks like scanning)", 429
        return None, 0

    def _request_reason(self, flow: http.HTTPFlow, host: str) -> tuple[str | None, int]:
        req = flow.request
        header = req.host_header
        if header is not None:
            try:
                header_host = split_hostport(header)[0]
            except ValueError:
                return "malformed Host header", 403
            if header_host != host:
                return f"Host header {header_host} does not match destination {host}", 403
        if req.port not in CONNECT_PORTS:
            return f"port {req.port} is not allowed (only web ports 80 and 443)", 403
        if host in pkgcheck.REGISTRY_HOSTS:
            pkg = pkgcheck.parse_package(host, req.path)
            if pkg is not None:
                flow.metadata[PACKAGE] = {"ecosystem": pkg.ecosystem, "name": pkg.name, "version": pkg.version}
                index = self._index()
                if index is None:
                    return "package check list not loaded: package downloads are paused, try again later", 403
                advisory = index.match(pkg)
                if advisory:
                    return (f"package {pkg.ecosystem} {pkg.name} {pkg.version} is known to be malicious "
                            f"({advisory}, https://osv.dev/vulnerability/{advisory})"), 403
                return self._body_size_reason(req)
            if pkgcheck.package_path(host, req.path):
                return f"unrecognised package download on {host}", 403
        ext = blocked_extension(req.path)
        if ext:
            return f"executable or package download ({ext})", 403
        return self._body_size_reason(req)

    def _body_size_reason(self, req: http.Request) -> tuple[str | None, int]:
        length = req.headers.get("content-length")
        if length is not None:
            if not length.strip().isdigit():
                return "malformed Content-Length", 403
            if int(length) > self.max_request_bytes:
                return f"request body over {self.max_request_bytes} bytes", 413
        return None, 0

    def _index(self) -> "pkgcheck.Index | None":
        """The malicious package index. The file is stat-ed at most once per WINDOW_SECONDS and reloaded when its
        mtime changes. A file that fails to load (corrupt, half-written) leaves the last good index in use."""
        now = self.clock()
        with self._idx_lock:
            if self._idx_checked is not None and now - self._idx_checked < WINDOW_SECONDS:
                return self._idx
            self._idx_checked = now
            try:
                mtime = os.stat(self.index_path).st_mtime
                if self._idx is None or mtime != self._idx_mtime:
                    self._idx = pkgcheck.load_index(self.index_path)
                    self._idx_mtime = mtime
            except Exception:
                pass  # missing or bad file: keep whatever was last loaded
            return self._idx

    def _run_cached(self, client_ip: str) -> bool:
        hit = self._runs.get(client_ip)
        return hit is not None and self.clock() - hit[0] < RUN_CACHE_SECONDS

    async def _warm_run(self, client_ip: str) -> None:
        """Reverse-look-up the client off the event loop, waiting at most RUN_LOOKUP_SECONDS. A timeout or an
        error caches None, so a slow resolver cannot stall traffic."""
        name = None
        try:
            name = await asyncio.wait_for(asyncio.get_running_loop().run_in_executor(None, self.reverse, client_ip),
                                          RUN_LOOKUP_SECONDS)
        except Exception:
            pass
        run = None
        if name:
            m = re.search(r"(?:^|-)run-(.+)$", name.split(".", 1)[0].lower())
            run = m.group(1) if m else None
        if len(self._runs) > 4096:
            self._runs.clear()
        self._runs[client_ip] = (self.clock(), run)

    def _run_of(self, client_ip: str) -> str | None:
        """The run id from the client's reverse name (`run-<id>.runnet-<id>`), as cached by _warm_run. Never looks up."""
        hit = self._runs.get(client_ip)
        return hit[1] if hit else None

    @staticmethod
    def _type_reason(resp: http.Response) -> str | None:
        ctype = resp.headers.get("content-type", "").split(";")[0].strip().lower()
        return f"executable content type {ctype}" if ctype in BLOCKED_TYPES else None

    @staticmethod
    def _body_reason(resp: http.Response) -> str | None:
        prefix = Prefix(resp.headers.get("content-encoding"))
        prefix.feed(resp.raw_content or b"")
        decision = prefix.decide(final=True)
        return None if decision == "pass" else decision

    def _new_destination_ok(self, client: str, host: str) -> bool:
        now = self.clock()
        with self._lock:
            seen = self._dests[client]
            for h in [h for h, t in seen.items() if t <= now - WINDOW_SECONDS]:
                del seen[h]
            if host in seen:
                seen[host] = now
                return True
            ip = _is_ip(host)
            count = sum(1 for h in seen if _is_ip(h)) if ip else len(seen)
            if count >= (self.ip_hosts_per_min if ip else self.hosts_per_min):
                return False
            seen[host] = now
            return True

    def _allow(self, client: str) -> bool:
        now = self.clock()
        with self._lock:
            seen = self._seen[client]
            while seen and seen[0] <= now - WINDOW_SECONDS:
                seen.popleft()
            if len(seen) >= self.rate_per_min:
                return False
            seen.append(now)
            return True

    # actions

    @staticmethod
    def _body_may_stream(req: http.Request) -> bool:
        if req.stream:
            return True
        length = req.headers.get("content-length")
        if length is None:
            return req.method not in ("GET", "HEAD", "OPTIONS", "TRACE", "CONNECT")
        return not length.strip().isdigit() or int(length) > STREAM_BYTES

    def _refuse_request(self, flow: http.HTTPFlow, status: int, reason: str) -> None:
        flow.metadata[BLOCKED] = reason
        if self._body_may_stream(flow.request):
            # A response cannot be set on a streaming request, and buffering the body costs memory: drop it.
            flow.request.stream = False
            flow.kill()
        else:
            flow.request.stream = False
            flow.response = _block_response(status, reason)
        self._log(flow, status=status)

    def _refuse_response(self, flow: http.HTTPFlow, reason: str) -> None:
        """Replace a response whose headers are in but whose body is not: send the block page, drop the body."""
        flow.metadata[BLOCKED] = reason
        page = _block_response(403, reason)
        page.stream = _Swallow(page.raw_content)
        flow.response = page
        self._log(flow, status=403)

    def _request_counter(self, flow: http.HTTPFlow):
        limit = self.max_request_bytes
        sent = 0

        def count(chunk: bytes) -> bytes:
            nonlocal sent
            if flow.metadata.get(BLOCKED):
                return b""
            sent += len(chunk)
            if sent > limit:
                self._kill(flow, f"request body over {limit} bytes", 413)
                return b""
            return chunk
        return count

    def _magic_guard(self, flow: http.HTTPFlow):
        prefix = Prefix(flow.response.headers.get("content-encoding"))
        held = bytearray()
        state = {"passed": False}

        def guard(chunk: bytes) -> bytes:
            try:
                if flow.metadata.get(BLOCKED):
                    return b""
                flow.metadata[SENT_BYTES] = flow.metadata.get(SENT_BYTES, 0) + len(chunk)
                if state["passed"]:
                    return chunk
                held.extend(chunk)
                prefix.feed(chunk)
                decision = prefix.decide(final=chunk == b"")
                if decision is None:
                    return b""
                if decision == "pass":
                    state["passed"] = True
                    out = bytes(held)
                    held.clear()
                    return out
                held.clear()
                self._kill(flow, decision, 403)
                return b""
            except Exception as e:
                held.clear()
                self._kill(flow, f"proxy error ({type(e).__name__})", 403)
                return b""
        return guard

    def _kill(self, flow: http.HTTPFlow, reason: str, status: int) -> None:
        flow.metadata[BLOCKED] = reason
        try:
            if flow.killable:
                flow.kill()
        finally:
            try:
                self._log(flow, status=status)
            except Exception:
                pass

    def _fail(self, flow: http.HTTPFlow, phase: str, reason: str) -> None:
        """Fail closed after a hook raised. Never raises itself."""
        try:
            if phase in ("connect", "request"):
                self._refuse_request(flow, 403, reason)
            elif phase == "response_headers":
                self._refuse_response(flow, reason)
            elif phase == "response":
                flow.metadata[BLOCKED] = reason
                if callable(flow.response.stream) or flow.response.stream:
                    flow.kill()  # already sent: cut the connection
                else:
                    flow.response = _block_response(403, reason)
                self._log(flow, status=403)
            else:
                self._log(flow)
        except Exception:
            try:
                if flow.killable:
                    flow.kill()
            except Exception:
                pass

    # log

    @staticmethod
    def _client(flow: http.HTTPFlow) -> str:
        peer = flow.client_conn.peername
        return str(peer[0]) if peer else "unknown"

    def _log(self, flow: http.HTTPFlow, status: int | None = None) -> None:
        if flow.metadata.get(LOGGED):
            return
        resp = flow.response
        if status is None and resp is not None:
            status = resp.status_code
        if resp is None or SENT_BYTES in flow.metadata:
            size = flow.metadata.get(SENT_BYTES)
        elif resp.stream:
            size = None
        else:
            size = len(resp.raw_content or b"")
        line = {
            "t": time.time(),
            "client": self._client(flow),
            "method": flow.request.method,
            "host": _norm(flow.request.host),
            "port": flow.request.port,
            # Built from the real destination. The query string is left out: login links and OAuth callbacks
            # carry codes and tokens there.
            "url": flow.request.url.split("?", 1)[0] if flow.request.method != "CONNECT" else None,
            "host_header": flow.request.host_header,
            "status": status,
            "bytes": size,
            "blocked": flow.metadata.get(BLOCKED),
            "gateway": bool(flow.metadata.get(GATEWAY)),
            "error": str(flow.error.msg) if flow.error else None,
        }
        pkg = flow.metadata.get(PACKAGE)
        if pkg:
            line["package"] = pkg
            line["verdict"] = "refused" if flow.metadata.get(BLOCKED) else "allowed"
            line["run"] = self._run_of(self._client(flow))
        data = json.dumps(line) + "\n"
        with self._lock:
            os.makedirs(os.path.dirname(self.log_path) or ".", exist_ok=True)
            with open(self.log_path, "a", encoding="utf-8") as fh:
                fh.write(data)
        flow.metadata[LOGGED] = True


addons = [Filter()]
