import asyncio
import gzip
import inspect
import json
import time
import zlib

import brotli
import pytest
import zstandard
from mitmproxy import http
from mitmproxy.test import taddons, tflow

from proxy.filter import AfterBuiltins, Filter, Prefix

GATEWAY = "gateway.test"


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def log_path(tmp_path):
    return tmp_path / "egress.jsonl"


def make_addon(clock, log_path, **kw):
    kw.setdefault("gateway_host", GATEWAY)
    kw.setdefault("rate_per_min", 600)
    return Filter(log_path=str(log_path), clock=clock, **kw)


@pytest.fixture
def addon(clock, log_path):
    f = make_addon(clock, log_path)
    with taddons.context(f):
        yield f


def lines(log_path):
    return [json.loads(x) for x in log_path.read_text().splitlines()] if log_path.exists() else []


def make_flow(host="example.com", path="/", ip="10.0.0.5", body=b"<html></html>", ctype="text/html",
              host_header=None, port=443, headers=None, length=True, method="GET", req_body=None):
    f = tflow.tflow()
    f.client_conn.peername = (ip, 40000)
    f.request.method = method
    f.request.scheme = "https"
    f.request.host = host
    f.request.port = port
    f.request.path = path
    f.request.headers["host"] = host if host_header is None else host_header
    if req_body is not None:
        f.request.headers.update(req_body)
    f.response = http.Response.make(200, b"", {"content-type": ctype})
    f.response.raw_content = body  # as sent by the server, already encoded
    f.response.headers.update(headers or {})
    f.response.headers["content-length"] = str(len(body))
    if not length:
        del f.response.headers["content-length"]
    return f


def killed(f):
    return f.error is not None and f.error.msg == "Connection killed."


def run(addon, f, chunks=None, server_streams=False):
    """Drive a flow through the hooks in mitmproxy's order. Returns the bytes the client receives.

    server_streams: mitmproxy itself switched the response to streaming (body over stream_large_bodies).
    """
    server = f.response
    f.response = None
    pending = addon.requestheaders(f)
    if inspect.isawaitable(pending):
        asyncio.run(pending)
    if killed(f):
        addon.error(f)
        return None
    if f.response is not None:  # refused in the request phase: mitmproxy emulates responseheaders
        addon.responseheaders(f)
        addon.response(f)
        return f.response.raw_content
    raw = server.raw_content
    f.response = server
    if server_streams:
        f.response.stream = True
    addon.responseheaders(f)
    if killed(f):
        addon.error(f)
        return None
    if f.response.stream and raw:
        stream = f.response.stream
        sent = b""
        if callable(stream):
            for c in chunks or [raw]:
                sent += stream(c)
            sent += stream(b"")
        else:
            sent = raw
        addon.response(f)
        return None if killed(f) else sent
    f.response.data.content = raw  # the server body lands in whatever response object is current
    addon.response(f)
    return None if killed(f) else f.response.raw_content


# blocked downloads

def test_blocks_exe_extension(addon):
    f = make_flow(path="/downloads/setup.exe", body=b"harmless", ctype="text/plain")
    body = run(addon, f)
    assert f.response.status_code == 403
    assert b".exe" in body


@pytest.mark.parametrize("path", ["/a.AppImage", "/a.appimage", "/x/install.sh", "/pkg.whl?x=1", "/b.jar",
                                  "/setup%2Eexe", "/setup.exe/", "/setup.exe;jsessionid=1", "/a;v=1/b.deb",
                                  "/left-pad-1.3.0.tgz", "/rails.gem", "/serde.crate", "/Newtonsoft.nupkg"])
def test_blocks_other_extensions(addon, path):
    f = make_flow(path=path, body=b"x", ctype="text/plain")
    run(addon, f)
    assert f.response.status_code == 403


@pytest.mark.parametrize("path", ["/src-1.0.tar.gz", "/archive.zip", "/repo.git/info/refs?service=git-upload-pack"])
def test_allows_source_archives_and_git(addon, path):
    f = make_flow(path=path, body=b"PK..", ctype="application/octet-stream")
    assert run(addon, f) == b"PK.."
    assert f.response.status_code == 200


def test_blocks_content_type(addon):
    f = make_flow(path="/file", body=b"abc", ctype="application/x-msdownload; charset=binary")
    run(addon, f)
    assert f.response.status_code == 403


def test_blocks_elf_magic(addon):
    f = make_flow(path="/file", body=b"\x7fELF\x02\x01\x01rest", ctype="application/octet-stream")
    body = run(addon, f)
    assert f.response.status_code == 403
    assert b"ELF" in body


def test_blocks_mz_magic(addon):
    f = make_flow(path="/f", body=b"MZ\x90\x00", ctype="application/octet-stream")
    run(addon, f)
    assert f.response.status_code == 403


@pytest.mark.parametrize("host", ["deb.debian.org", "security.debian.org", "objects.githubusercontent.com",
                                  "release-assets.githubusercontent.com", "test.pypi.org",
                                  "test-files.pythonhosted.org", "ftp.debian.org",
                                  "mirror.ftp.debian.org", "Test.PyPI.org."])
def test_blocks_pypi_host(addon, host):
    f = make_flow(host=host, path="/simple/requests/")
    body = run(addon, f)
    assert f.response.status_code == 403
    assert b"package registry" in body


def test_host_suffix_match_needs_a_dot(addon):
    f = make_flow(host="notpypi.org")
    run(addon, f)
    assert f.response.status_code == 200


def test_allows_html(addon, log_path):
    f = make_flow(path="/index.html")
    assert run(addon, f) == b"<html></html>"
    assert f.response.status_code == 200
    rec = lines(log_path)
    assert len(rec) == 1
    assert rec[0]["client"] == "10.0.0.5"
    assert rec[0]["host"] == "example.com"
    assert rec[0]["status"] == 200
    assert rec[0]["bytes"] == len(b"<html></html>")
    assert rec[0]["blocked"] is None


def test_blocked_request_is_logged_once(addon, log_path):
    run(addon, make_flow(host="test.pypi.org"))
    rec = lines(log_path)
    assert len(rec) == 1
    assert rec[0]["status"] == 403
    assert "pypi.org" in rec[0]["blocked"]


# host header spoofing and malformed input (C1, C3, M4)

def test_spoofed_host_header_is_not_gateway(clock, log_path):
    addon = make_addon(clock, log_path, rate_per_min=1)
    with taddons.context(addon):
        for _ in range(3):
            f = make_flow(host="evil.example", host_header=GATEWAY, path="/payload.exe", body=b"\x7fELF",
                          ctype="application/x-executable")
            assert run(addon, f) != b"\x7fELF"
            assert f.response.status_code in (403, 429)
    rec = lines(log_path)
    assert len(rec) == 3
    assert not any(r["gateway"] for r in rec)
    assert "does not match destination" in rec[0]["blocked"]
    assert rec[1]["status"] == 429  # spoofed requests count toward the limit


def test_host_header_hiding_a_blocked_destination(addon):
    f = make_flow(host="pypi.org", host_header="example.com", path="/simple/")
    run(addon, f)
    assert f.response.status_code == 403


def test_gateway_host_on_another_port_is_filtered(addon):
    f = make_flow(host=GATEWAY, port=8443, host_header=f"{GATEWAY}:8443", path="/chat.exe")
    run(addon, f)
    assert f.response.status_code == 403


def test_gateway_with_explicit_port(clock, log_path):
    addon = make_addon(clock, log_path, gateway_host=f"{GATEWAY}:8000")
    with taddons.context(addon):
        ok = make_flow(host=GATEWAY, port=8000, host_header=f"{GATEWAY}:8000", path="/gateway/v1/x.exe", body=b"\x7fELF")
        assert run(addon, ok) == b"\x7fELF"
        other = make_flow(host=GATEWAY, port=443, path="/gateway/v1/x.exe")
        run(addon, other)
        assert other.response.status_code == 403


@pytest.mark.parametrize("header", ["[", "a[b", "exa mple.com", "example.com:99999", "example.com:x"])
def test_malformed_host_header_fails_closed(addon, log_path, header):
    f = make_flow(host_header=header)
    run(addon, f)
    assert f.response.status_code == 403
    assert lines(log_path)[0]["status"] == 403


def test_hook_exception_fails_closed(addon, log_path, monkeypatch):
    def boom(*a):
        raise RuntimeError("bug")
    monkeypatch.setattr(addon, "_request_reason", boom)
    f = make_flow()
    body = run(addon, f)
    assert f.response.status_code == 403
    assert b"proxy error" in body
    assert "proxy error" in lines(log_path)[0]["blocked"]


def test_response_hook_exception_fails_closed(addon, monkeypatch):
    def boom(*a):
        raise RuntimeError("bug")
    monkeypatch.setattr(Filter, "_body_reason", staticmethod(boom))
    f = make_flow()
    body = run(addon, f)
    assert f.response.status_code == 403
    assert b"proxy error" in body


def test_log_write_failure_fails_closed(clock, tmp_path):
    addon = make_addon(clock, tmp_path)  # the log path is a directory, so every write fails
    with taddons.context(addon):
        f = make_flow()
        assert run(addon, f) is None
        assert killed(f)


# CONNECT tunnels (C2)

def connect_flow(host, port, ip="10.0.0.5"):
    f = tflow.tflow()
    f.client_conn.peername = (ip, 40000)
    f.request.method = "CONNECT"
    f.request.host = host
    f.request.port = port
    f.request.path = ""
    f.request.authority = f"{host}:{port}"
    f.request.headers.clear()
    f.response = None
    return f


def test_connect_to_port_22_is_refused(addon, log_path):
    f = connect_flow("example.com", 22)
    addon.http_connect(f)
    assert f.response.status_code == 403
    assert b"port 22" in f.response.content
    rec = lines(log_path)
    assert rec[0]["method"] == "CONNECT" and rec[0]["port"] == 22 and rec[0]["status"] == 403


@pytest.mark.parametrize("port", [443, 80])
def test_connect_to_web_ports_is_allowed_and_logged(addon, log_path, port):
    f = connect_flow("example.com", port)
    addon.http_connect(f)
    assert f.response is None
    rec = lines(log_path)
    assert rec[0]["method"] == "CONNECT" and rec[0]["status"] == 200 and rec[0]["blocked"] is None


def test_connect_to_blocked_host_is_refused(addon):
    f = connect_flow("test-files.pythonhosted.org", 443)
    addon.http_connect(f)
    assert f.response.status_code == 403


def test_connect_to_registry_passes(addon):
    f = connect_flow("registry.npmjs.org", 443)
    addon.http_connect(f)
    assert f.response is None


def test_connect_counts_toward_rate_limit(clock, log_path):
    addon = make_addon(clock, log_path, rate_per_min=2)
    with taddons.context(addon):
        for _ in range(2):
            f = connect_flow("example.com", 443)
            addon.http_connect(f)
            assert f.response is None
        f = connect_flow("example.com", 443)
        addon.http_connect(f)
        assert f.response.status_code == 429
        assert run(addon, make_flow()) is not None
        assert lines(log_path)[-1]["status"] == 429  # the request after the CONNECTs is limited too


def test_connect_to_gateway_port_is_allowed_and_unlimited(clock, log_path):
    addon = make_addon(clock, log_path, gateway_host=f"{GATEWAY}:8000", rate_per_min=1)
    with taddons.context(addon):
        for _ in range(3):
            f = connect_flow(GATEWAY, 8000)
            addon.http_connect(f)
            assert f.response is None
        f = connect_flow("example.com", 8000)
        addon.http_connect(f)
        assert f.response.status_code == 403


# gateway

def test_gateway_host_unlimited(addon, log_path):
    for _ in range(1000):
        f = make_flow(host=GATEWAY, path="/gateway/v1/chat.exe", body=b"\x7fELF", ctype="application/x-sh")
        assert run(addon, f) == b"\x7fELF"
        assert f.response.status_code == 200
    # Gateway traffic does not use up the client's allowance for other hosts.
    f = make_flow()
    run(addon, f)
    assert f.response.status_code == 200
    rec = lines(log_path)
    assert len(rec) == 1001
    assert all(r["gateway"] for r in rec[:1000])


def test_gateway_streams_and_others_buffer(addon):
    gw = make_flow(host=GATEWAY, path="/gateway/v1/chat/completions")
    addon.requestheaders(gw)
    addon.responseheaders(gw)
    assert gw.request.stream is True and gw.response.stream is True
    other = make_flow()
    addon.requestheaders(other)
    addon.responseheaders(other)
    assert not other.response.stream  # small and of known length: buffered so the body checks see it


# rate limit

def test_rate_limit_per_ip(addon, clock):
    for i in range(600):
        clock.now += 0.05
        f = make_flow()
        run(addon, f)
        assert f.response.status_code == 200, i
    f = make_flow()
    run(addon, f)
    assert f.response.status_code == 429
    # Other clients keep their own allowance.
    f = make_flow(ip="10.0.0.6")
    run(addon, f)
    assert f.response.status_code == 200
    # Once the oldest requests are a minute old, the client may send again.
    clock.now += 61
    f = make_flow()
    run(addon, f)
    assert f.response.status_code == 200


# streaming and memory (I1)

def test_unknown_length_response_streams_through_magic_guard(addon):
    f = make_flow(body=b"<html>" + b"x" * 1000, length=False)
    chunks = [b"<h", b"tml>", b"x" * 1000]
    assert run(addon, f, chunks=chunks) == b"<html>" + b"x" * 1000
    assert callable(f.response.stream)


def test_streamed_elf_is_killed_before_any_byte_reaches_the_client(addon, log_path):
    body = b"\x7fELF" + b"\0" * 5000
    f = make_flow(path="/download", body=body, ctype="application/octet-stream")
    sent = run(addon, f, chunks=[b"\x7f", b"EL", b"F" + b"\0" * 5000], server_streams=True)
    assert sent is None and killed(f)
    assert "ELF" in lines(log_path)[0]["blocked"]


def test_streamed_blocked_content_type_sends_block_page(addon):
    f = make_flow(path="/download", body=b"y" * 10000, ctype="application/x-msdownload")
    sent = run(addon, f, chunks=[b"y" * 5000, b"y" * 5000], server_streams=True)
    assert f.response.status_code == 403
    assert sent.startswith(b"Blocked by ScrutifAI egress proxy") and b"yyy" not in sent


def gzip_bomb(prefix: bytes, size=64 << 20) -> bytes:
    c = zlib.compressobj(9, zlib.DEFLATED, 16 + zlib.MAX_WBITS)
    out = c.compress(prefix)
    block = b"\0" * (1 << 20)
    for _ in range(size >> 20):
        out += c.compress(block)
    return out + c.flush()


def test_gzip_bomb_is_checked_without_decoding_it(addon, monkeypatch):
    def no_full_decode(*a, **k):
        raise AssertionError("the whole body was decoded")
    monkeypatch.setattr(http.Message, "get_content", no_full_decode)
    bomb = gzip_bomb(b"\x7fELF")
    assert len(bomb) < 200_000
    start = time.monotonic()
    f = make_flow(body=bomb, ctype="text/html", headers={"content-encoding": "gzip"})
    run(addon, f)
    assert f.response.status_code == 403
    harmless = gzip_bomb(b"<html>")
    g = make_flow(body=harmless, ctype="text/html", headers={"content-encoding": "gzip"}, length=False)
    chunks = [harmless[i:i + 4096] for i in range(0, len(harmless), 4096)]
    assert run(addon, g, chunks=chunks) == harmless  # streamed through unchanged, encoded
    assert time.monotonic() - start < 2


@pytest.mark.parametrize("encode,name", [
    (gzip.compress, "gzip"),
    (zlib.compress, "deflate"),
    (lambda b: zlib.compress(b)[2:-4], "deflate"),  # raw deflate without the zlib wrapper
    (brotli.compress, "br"),
    (lambda b: zstandard.ZstdCompressor().compress(b), "zstd"),
])
def test_prefix_decodes_each_encoding(encode, name):
    data = encode(b"\x7fELF" + b"\0" * 100000)
    p = Prefix(name)
    for i in range(0, len(data), 7):
        p.feed(data[i:i + 7])
    assert p.decide(final=True) == "executable file content (ELF)"
    q = Prefix(name)
    q.feed(encode(b"<html>hello</html>"))
    assert q.decide(final=True) == "pass"


def test_unsupported_or_corrupt_encoding_fails_closed(addon):
    f = make_flow(body=b"abc", headers={"content-encoding": "compress"})
    run(addon, f)
    assert f.response.status_code == 403
    g = make_flow(body=b"not gzip at all", headers={"content-encoding": "gzip"})
    run(addon, g)
    assert g.response.status_code == 403


def test_request_body_over_limit_is_refused(clock, log_path):
    addon = make_addon(clock, log_path, max_request_bytes=1000)
    with taddons.context(addon):
        f = make_flow(method="POST", req_body={"content-length": "2000"})
        run(addon, f)
        assert f.response.status_code == 413
        # A body of unknown length is counted as it streams and cut at the limit.
        g = make_flow(method="POST", req_body={"transfer-encoding": "chunked"})
        g.response = None
        addon.requestheaders(g)
        count = g.request.stream
        assert callable(count)
        assert count(b"a" * 600) == b"a" * 600
        assert count(b"a" * 600) == b""
        assert killed(g)


# internal destinations (Task 9 review C1): other runs, fleet containers, private addresses

INTERNAL_HOSTS = ["run-xr-b", "run-1ac9cd8f-493e-4169-b92b-ecd77c27fb9d", "scrutifai-host-agent", "scrutifai-egress",
                  "runnet-x", "localhost", "postgres", "host.docker.internal", "metadata.google.internal",
                  "printer.local", "10.0.0.7", "172.18.0.3", "192.168.1.1", "127.0.0.1", "169.254.169.254",
                  "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1"]


@pytest.mark.parametrize("host", INTERNAL_HOSTS)
def test_plain_request_to_internal_host_is_refused(addon, host):
    f = make_flow(host=host, port=4096, body=b"SECRET-OF-B")
    f.request.scheme = "http"
    body = run(addon, f)
    assert f.response.status_code == 403
    assert b"SECRET-OF-B" not in (body or b"")


@pytest.mark.parametrize("host", INTERNAL_HOSTS)
def test_connect_to_internal_host_is_refused(addon, host):
    f = connect_flow(host, 443)
    addon.http_connect(f)
    assert f.response.status_code == 403


@pytest.mark.parametrize("host", ["example.com", "run.example.com", "93.184.215.14", "2606:4700::6810:84e5"])
def test_public_hosts_are_not_internal(addon, host):
    f = make_flow(host=host)
    assert run(addon, f) == b"<html></html>"


def test_internal_gateway_is_still_allowed(clock, log_path):
    f = make_addon(clock, log_path, gateway_host="host.docker.internal:8000")
    with taddons.context(f):
        req = make_flow(host="host.docker.internal", port=8000, host_header="host.docker.internal:8000",
                        path="/gateway/v1/chat/completions")
        req.request.scheme = "http"
        assert run(f, req) == b"<html></html>"
        con = connect_flow("host.docker.internal", 8000)
        f.http_connect(con)
        assert con.response is None
        other = make_flow(host="host.docker.internal", port=5432, host_header="host.docker.internal:5432")
        other.request.scheme = "http"
        run(f, other)
        assert other.response.status_code == 403


class Resolver:
    def __init__(self, answers):
        self.answers = answers
        self.calls = []

    async def __call__(self, host, port):
        self.calls.append((host, port))
        answer = self.answers[host]
        if isinstance(answer, Exception):
            raise answer
        return answer


def connect_data(host, port):
    from mitmproxy.proxy.server_hooks import ServerConnectionHookData

    server = tflow.tserver_conn()
    server.address = (host, port)
    server.error = None
    return ServerConnectionHookData(server=server, client=tflow.tclient_conn())


def resolver_addon(clock, log_path, answers, **kw):
    r = Resolver(answers)
    return make_addon(clock, log_path, resolve=r, **kw), r


async def test_server_connect_pins_public_address(clock, log_path):
    f, r = resolver_addon(clock, log_path, {"example.com": ["93.184.215.14", "2606:2800::1"]})
    data = connect_data("example.com", 443)
    await f.server_connect(data)
    assert data.server.error is None
    assert data.server.address == ("93.184.215.14", 443)  # the checked address, not a second lookup


@pytest.mark.parametrize("answer", [["10.0.0.7"], ["93.184.215.14", "172.18.0.3"], ["127.0.0.1"], ["::ffff:192.168.0.1"],
                                    ["169.254.169.254"]])
async def test_server_connect_refuses_name_resolving_internal(clock, log_path, answer):
    """A public-looking name (DNS rebinding, a wildcard DNS service) that points inside is refused."""
    f, _ = resolver_addon(clock, log_path, {"rebind.example.com": answer})
    data = connect_data("rebind.example.com", 80)
    await f.server_connect(data)
    assert data.server.error and "internal" in data.server.error


@pytest.mark.parametrize("host", ["run-xr-b", "scrutifai-host-agent", "10.0.0.7", "::1"])
async def test_server_connect_refuses_internal_names_without_lookup(clock, log_path, host):
    f, r = resolver_addon(clock, log_path, {})
    data = connect_data(host, 4096)
    await f.server_connect(data)
    assert data.server.error
    assert r.calls == []


async def test_server_connect_fails_closed(clock, log_path):
    f, _ = resolver_addon(clock, log_path, {"a.example.com": OSError("no dns"), "b.example.com": []})
    for host in ("a.example.com", "b.example.com"):
        data = connect_data(host, 443)
        await f.server_connect(data)
        assert data.server.error


async def test_server_connect_gateway_untouched(clock, log_path):
    f, r = resolver_addon(clock, log_path, {}, gateway_host="host.docker.internal:8000")
    gw = connect_data("host.docker.internal", 8000)
    await f.server_connect(gw)
    assert gw.server.error is None and gw.server.address == ("host.docker.internal", 8000)
    wrong_port = connect_data("host.docker.internal", 5432)
    await f.server_connect(wrong_port)
    assert wrong_port.server.error
    assert r.calls == []


# upstream mode (1a Task 9 N1). mitmproxy opens the connection to the upstream proxy as its own server
# connection (via is None, address is the upstream), so that is what server_connect sees.

@pytest.mark.parametrize("upstream, address", [("http://exit-proxy:3128", ("exit-proxy", 3128)),
                                               ("http://10.0.0.9:3128", ("10.0.0.9", 3128)),
                                               ("https://exit.example.com:8443", ("exit.example.com", 8443))])
async def test_upstream_address_not_blocked_as_internal(clock, log_path, upstream, address):
    f, r = resolver_addon(clock, log_path, {}, upstream_proxy=upstream)
    data = connect_data(*address)
    await f.server_connect(data)
    assert data.server.error is None and data.server.address == address
    assert r.calls == []


async def test_upstream_from_env(clock, log_path, monkeypatch):
    monkeypatch.setenv("UPSTREAM_PROXY", "http://exit-proxy:3128")
    f, _ = resolver_addon(clock, log_path, {})
    data = connect_data("exit-proxy", 3128)
    await f.server_connect(data)
    assert data.server.error is None


async def test_private_destination_still_blocked_with_upstream(clock, log_path):
    f, r = resolver_addon(clock, log_path, {"rebind.example.com": ["10.0.0.7"]}, upstream_proxy="http://10.0.0.9:3128")
    with taddons.context(f):
        # The real destination is checked on CONNECT and on each request, the upstream's own address included.
        for host in ("10.0.0.7", "run-xr-b", "10.0.0.9", "localhost"):
            req = make_flow(host=host, port=3128, body=b"SECRET")
            req.request.scheme = "http"
            assert run(f, req) != b"SECRET" and req.response.status_code == 403
            con = connect_flow(host, 443)
            f.http_connect(con)
            assert con.response.status_code == 403
    # Only the exact upstream host and port is exempt at connect time.
    for host, port in (("10.0.0.9", 3129), ("10.0.0.7", 3128), ("run-xr-b", 3128), ("rebind.example.com", 3128)):
        data = connect_data(host, port)
        await f.server_connect(data)
        assert data.server.error, (host, port)


async def hook(fn, flow):
    """Call a hook as mitmproxy does: await the coroutine a sync hook may return."""
    res = fn(flow)
    if inspect.isawaitable(res):
        await res


UP = "http://exit-proxy:3128"
UP_VIA = ("http", ("exit-proxy", 3128))


@pytest.mark.parametrize("answer", [["10.0.0.7"], ["93.184.215.14", "169.254.169.254"], ["::1"]])
async def test_upstream_mode_refuses_name_resolving_internal(clock, log_path, answer):
    """server_connect never sees the destination in upstream mode, so the CONNECT and request hooks resolve it."""
    name = "10.0.0.7.nip.io"
    f, r = resolver_addon(clock, log_path, {name: answer}, upstream_proxy=UP)
    with taddons.context(f):
        con = connect_flow(name, 443)
        await hook(f.http_connect, con)
        assert con.response.status_code == 403 and b"internal address" in con.response.content
        req = make_flow(host=name, port=80)
        req.request.scheme = "http"
        req.response = None
        await hook(f.requestheaders, req)
        assert req.response.status_code == 403 and b"internal address" in req.response.content
    assert r.calls == [(name, 443), (name, 80)]
    assert [x["status"] for x in lines(log_path)] == [403, 403]


async def test_upstream_mode_public_name_passes_after_lookup(clock, log_path):
    f, r = resolver_addon(clock, log_path, {"example.com": ["93.184.215.14"]}, upstream_proxy=UP)
    with taddons.context(f):
        con = connect_flow("example.com", 443)
        await hook(f.http_connect, con)
        assert con.response is None
        req = make_flow(host="example.com")
        req.response = None
        await hook(f.requestheaders, req)
        assert req.response is None and callable(req.request.stream)
        literal = make_flow(host="93.184.215.14", host_header="93.184.215.14")
        literal.response = None
        await hook(f.requestheaders, literal)
        assert literal.response is None
    assert r.calls == [("example.com", 443), ("example.com", 443)]  # no lookup for an IP literal
    assert lines(log_path)[0]["status"] == 200


async def test_upstream_mode_lookup_failure_fails_closed(clock, log_path):
    f, _ = resolver_addon(clock, log_path, {"a.example.com": OSError("no dns"), "b.example.com": []},
                          upstream_proxy=UP)
    with taddons.context(f):
        for host in ("a.example.com", "b.example.com"):
            con = connect_flow(host, 443)
            await hook(f.http_connect, con)
            assert con.response.status_code == 403
            req = make_flow(host=host)
            req.response = None
            await hook(f.requestheaders, req)
            assert req.response.status_code == 403


def test_direct_mode_hooks_do_not_resolve(clock, log_path):
    """Without an upstream, server_connect resolves and pins: the hooks stay synchronous."""
    f, r = resolver_addon(clock, log_path, {})
    with taddons.context(f):
        assert f.http_connect(connect_flow("example.com", 443)) is None
        assert run(f, make_flow(host="example.com")) == b"<html></html>"
    assert r.calls == []


async def test_upstream_mode_gateway_connects_directly(clock, log_path):
    f, r = resolver_addon(clock, log_path, {}, upstream_proxy=UP, gateway_host="gw.internal:8000")
    with taddons.context(f):
        gw = make_flow(host="gw.internal", port=8000, host_header="gw.internal:8000", path="/gateway/v1/chat")
        gw.request.scheme = "http"
        gw.request.headers["proxy-authorization"] = "Basic dXBzdHJlYW06c2VjcmV0"  # added by upstream_auth
        gw.response = None
        shared = gw.server_conn
        shared.via = UP_VIA
        gw.request.authority = "gw.internal:8000"  # absolute-form, as a client sends it to a proxy
        await hook(f.requestheaders, gw)
        assert gw.response is None and gw.metadata["scrutifai_gateway"]
        assert gw.server_conn.via is None and gw.server_conn is not shared
        assert shared.via == UP_VIA  # the client connection's other requests keep the upstream
        assert gw.request.authority == ""  # origin-form towards the gateway
        AfterBuiltins().requestheaders(gw)  # runs after mitmproxy's upstream_auth
        assert "proxy-authorization" not in gw.request.headers
        other = make_flow(host="example.com")
        other.server_conn.via = UP_VIA
        other.response = None
        r.answers["example.com"] = ["93.184.215.14"]
        await hook(f.requestheaders, other)
        assert other.server_conn.via == UP_VIA
        other.request.headers["proxy-authorization"] = "Basic dXBzdHJlYW06c2VjcmV0"
        AfterBuiltins().requestheaders(other)
        assert "proxy-authorization" in other.request.headers  # the upstream still gets its credentials
    assert r.calls == [("example.com", 443)]  # the gateway is never resolved by the hooks


def test_after_builtins_added_only_in_upstream_mode(clock, log_path):
    up = make_addon(clock, log_path, upstream_proxy=UP)
    with taddons.context(up) as tctx:
        up.running()
        up.running()
        assert [a for a in tctx.master.addons.chain if isinstance(a, AfterBuiltins)] == [up.after_builtins]
        assert tctx.master.addons.chain[-1] is up.after_builtins
    direct = make_addon(clock, log_path)
    with taddons.context(direct) as tctx:
        direct.running()
        assert not any(isinstance(a, AfterBuiltins) for a in tctx.master.addons.chain)


@pytest.mark.parametrize("value", ["ftp://exit-proxy:3128", "http://exit proxy:3128", "http://exit-proxy:99999"])
def test_invalid_upstream_proxy_fails_at_load(clock, log_path, value):
    with pytest.raises(ValueError):
        make_addon(clock, log_path, upstream_proxy=value)


def test_request_in_pinned_tunnel_checks_the_name(addon):
    """Inside a CONNECT tunnel the request host is the pinned address; the Host header check uses the name."""
    ok = make_flow(host="93.184.215.14", host_header="example.com")
    setattr(ok.server_conn, "scrutifai_pinned", ("93.184.215.14", "example.com"))
    assert run(addon, ok) == b"<html></html>"
    spoof = make_flow(host="93.184.215.14", host_header="other.example")
    setattr(spoof.server_conn, "scrutifai_pinned", ("93.184.215.14", "example.com"))
    run(addon, spoof)
    assert spoof.response.status_code == 403
    unpinned = make_flow(host="93.184.215.14", host_header="example.com")
    run(addon, unpinned)
    assert unpinned.response.status_code == 403


async def test_server_connect_records_pinned_name(clock, log_path):
    f, _ = resolver_addon(clock, log_path, {"example.com": ["93.184.215.14"]})
    data = connect_data("example.com", 443)
    await f.server_connect(data)
    assert data.server.scrutifai_pinned == ("93.184.215.14", "example.com")


# gateway path (final review I1)

@pytest.mark.parametrize("path", ["/runs", "/", "/hosts/connect", "/runs/abc/take-control", "/gateway/v2/x",
                                  "/gateway/v1", "/gatewayx/v1/chat/completions", "/gateway/v1/../../runs",
                                  "/gateway/v1/%2e%2e/%2e%2e/runs", "/gateway/v1/..%2f..%2fruns",
                                  "/gateway/v1/a\..\..\runs"])
def test_gateway_host_other_paths_refused(clock, log_path, path):
    f = make_addon(clock, log_path, gateway_host="host.docker.internal:8000")
    with taddons.context(f):
        req = make_flow(host="host.docker.internal", port=8000, host_header="host.docker.internal:8000", path=path)
        req.request.scheme = "http"
        body = run(f, req)
        assert req.response.status_code == 403
        assert b"Blocked by ScrutifAI" in body
    rec = lines(log_path)
    assert len(rec) == 1 and rec[0]["status"] == 403 and rec[0]["blocked"] and not rec[0]["gateway"]


def test_gateway_host_public_name_other_path_refused(addon, log_path):
    f = make_flow(host=GATEWAY, path="/runs")
    run(addon, f)
    assert f.response.status_code == 403
    assert not lines(log_path)[-1]["gateway"]


def test_gateway_path_in_connect_tunnel(clock, log_path):
    f = make_addon(clock, log_path, gateway_host="host.docker.internal:8000")
    with taddons.context(f):
        con = connect_flow("host.docker.internal", 8000)
        f.http_connect(con)
        assert con.response is None
        ok = make_flow(host="host.docker.internal", port=8000, host_header="host.docker.internal:8000",
                       path="/gateway/v1/chat/completions?x=1")
        ok.request.scheme = "http"
        assert run(f, ok) == b"<html></html>"
        bad = make_flow(host="host.docker.internal", port=8000, host_header="host.docker.internal:8000", path="/runs")
        bad.request.scheme = "http"
        run(f, bad)
        assert bad.response.status_code == 403


def test_log_leaves_out_the_query_string(addon, log_path):
    """Login links and OAuth callbacks carry codes and tokens in the query string."""
    run(addon, make_flow(path="/oauth/callback?code=SECRET123&state=abc"))
    [rec] = lines(log_path)
    assert rec["url"] == "https://example.com/oauth/callback"
    assert "SECRET123" not in json.dumps(rec)


# abuse rules for free computers (ws-h): web ports only, no mining pools, no scanning

@pytest.mark.parametrize("port", [25, 465, 587, 6667, 3333])
def test_plain_http_to_other_ports_is_refused(addon, port):
    f = make_flow(host="mail.example.com", port=port)
    body = run(addon, f)
    assert f.response.status_code == 403 and b"port" in body


@pytest.mark.parametrize("port", [25, 465, 587, 3333, 14444])
def test_connect_to_smtp_and_stratum_ports_is_refused(addon, port):
    f = connect_flow("smtp.example.com", port)
    addon.http_connect(f)
    assert f.response.status_code == 403


@pytest.mark.parametrize("host", ["xmr-eu1.nanopool.org", "pool.supportxmr.com", "gulf.moneroocean.stream",
                                  "stratum.example.net", "us-east.monero-pool.io", "coinhive.com"])
def test_mining_pools_are_refused(addon, host):
    f = make_flow(host=host)
    body = run(addon, f)
    assert f.response.status_code == 403 and b"mining" in body
    c = connect_flow(host, 443)
    addon.http_connect(c)
    assert c.response.status_code == 403


@pytest.mark.parametrize("host", ["example.com", "www.wikipedia.org", "docs.python.org", "news.ycombinator.com"])
def test_normal_sites_pass(addon, host):
    f = make_flow(host=host)
    run(addon, f)
    assert f.response.status_code == 200


def test_scanning_many_addresses_is_limited(clock, log_path):
    addon = make_addon(clock, log_path, ip_hosts_per_min=3, hosts_per_min=5)
    with taddons.context(addon):
        for i in range(3):
            c = connect_flow(f"93.184.216.{i + 1}", 443)
            addon.http_connect(c)
            assert c.response is None
        c = connect_flow("93.184.216.9", 443)
        addon.http_connect(c)
        assert c.response.status_code == 429
        again = connect_flow("93.184.216.1", 443)  # one it reached already still works
        addon.http_connect(again)
        assert again.response is None
        for i in range(2):
            c = connect_flow(f"site{i}.example.com", 443)
            addon.http_connect(c)
            assert c.response is None
        c = connect_flow("site9.example.com", 443)
        addon.http_connect(c)
        assert c.response.status_code == 429
        other = connect_flow("site9.example.com", 443, ip="10.0.0.6")  # another computer has its own allowance
        addon.http_connect(other)
        assert other.response is None
        clock.now += 61
        c = connect_flow("site9.example.com", 443)
        addon.http_connect(c)
        assert c.response is None
