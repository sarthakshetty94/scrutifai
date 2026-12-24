"""scrutifai-egress:v1 in upstream mode, against a plain mitmproxy upstream. Run with `pytest -m docker`.

Everything lives on two internal networks made for the test: the run network holds the run-like client and
the egress proxy, the upstream network holds the egress proxy, the upstream, a small HTTP target and a stub
model gateway. The upstream is a dotless name on a private address with proxy auth, the case 1a's filter
refused (Task 9 N1). The egress container's /etc/hosts gives the target name a public address and a second
name a private one, so the egress's own lookup (upstream mode) passes the first and refuses the second,
while the upstream reaches the target through Docker DNS.
"""

import json
import time
import uuid
from pathlib import Path

import docker
import pytest

pytestmark = pytest.mark.docker

EGRESS_IMAGE = "scrutifai-egress:v1"
MITM_IMAGE = "mitmproxy/mitmproxy:11.0.2"
CERTS = Path(__file__).resolve().parents[2] / "deploy" / "host" / "certs"
AUTH = "t12user:t12pass"


def _wait_log(container, text: str, timeout: float = 60) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        container.reload()
        if text in container.logs().decode(errors="replace"):
            return
        if container.status == "exited":
            break
        time.sleep(0.5)
    raise AssertionError(f"{container.name} never logged {text!r}:\n{container.logs().decode(errors='replace')}")


@pytest.fixture
def client():
    c = docker.from_env()
    try:
        c.images.get(MITM_IMAGE)
    except docker.errors.ImageNotFound:
        c.images.pull(MITM_IMAGE)
    return c


@pytest.fixture
def made(client):
    """Containers and networks the test creates. All are removed afterwards."""
    containers, networks = [], []
    yield containers, networks
    for c in containers:
        try:
            c.remove(force=True)
        except docker.errors.NotFound:
            pass
    for n in networks:
        try:
            n.remove()
        except docker.errors.NotFound:
            pass


CLIENT = """
import json, sys, time, urllib.error, urllib.request as r
o = r.build_opener(r.ProxyHandler({"http": sys.argv[1]}))
for url in sys.argv[2:]:
    for i in range(30):
        try:
            resp = o.open(url, timeout=20)
            status, body = resp.status, resp.read().decode(errors="replace")
        except urllib.error.HTTPError as e:
            status, body = e.code, e.read().decode(errors="replace")
        except OSError as e:
            status, body = None, repr(e)
        if status not in (None, 502, 503, 504):  # the target or gateway may still be starting
            break
        time.sleep(1)
    print(json.dumps({"url": url, "status": status, "body": body}), flush=True)
"""

GATEWAY_STUB = r"""
import http.server
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = ("GATEWAY " + self.path + "\n" + str(self.headers)).encode()
        self.send_response(200)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
http.server.HTTPServer(("", 8000), H).serve_forever()
"""


def test_traffic_exits_through_upstream(client, made):
    containers, networks = made
    u = uuid.uuid4().hex[:8]
    runnet = client.networks.create(f"t12-run-{u}", driver="bridge", internal=True)
    networks.append(runnet)
    upnet = client.networks.create(f"t12-up-{u}", driver="bridge", internal=True)
    networks.append(upnet)

    target_name = f"t12-{u}.example.com"  # public-looking, and public in the egress's /etc/hosts
    private_name = f"t12-{u}-priv.example.com"  # public-looking, but private in the egress's /etc/hosts
    target = client.containers.create(MITM_IMAGE, entrypoint=["python3", "-m", "http.server", "8000"],
                                      working_dir="/tmp", name=f"t12-target-{u}", network=upnet.name)
    containers.append(target)
    upnet.disconnect(target)
    upnet.connect(target, aliases=[target_name, private_name])
    target.start()

    gateway_name = f"t12-gw-{u}"
    gateway = client.containers.run(MITM_IMAGE, entrypoint=["python3", "-c", GATEWAY_STUB], name=gateway_name,
                                    network=upnet.name, detach=True)
    containers.append(gateway)

    upstream_name = f"t12-upstream-{u}"
    upstream = client.containers.run(MITM_IMAGE, ["mitmdump", "--listen-port", "8080", "--set", f"proxyauth={AUTH}"],
                                     name=upstream_name, network=upnet.name, detach=True,
                                     environment={"PYTHONUNBUFFERED": "1"})  # flows reach the log at once
    containers.append(upstream)

    egress_name = f"t12-egress-{u}"
    egress = client.containers.create(
        EGRESS_IMAGE, name=egress_name, network=runnet.name,
        environment={"UPSTREAM_PROXY": f"http://{upstream_name}:8080", "UPSTREAM_PROXY_AUTH": AUTH,
                     "GATEWAY_HOST": f"{gateway_name}:8000", "PYTHONUNBUFFERED": "1"},
        extra_hosts={target_name: "93.184.215.14", private_name: "10.0.0.7"},
        volumes={str(CERTS): {"bind": "/certs", "mode": "ro"}}, tmpfs={"/logs": ""})
    containers.append(egress)
    upnet.connect(egress)
    egress.start()

    _wait_log(upstream, "listening at")
    _wait_log(egress, "listening at")

    urls = {
        "target": f"http://{target_name}:8000/?marker={u}",
        "private": f"http://{private_name}:8000/?marker=priv-{u}",
        "gateway": f"http://{gateway_name}:8000/gateway/v1/models?marker=gw-{u}",
    }
    run_like = client.containers.run(MITM_IMAGE, entrypoint=["python3", "-c", CLIENT, f"http://{egress_name}:8080",
                                                             *urls.values()],
                                     name=f"t12-client-{u}", network=runnet.name, detach=True)
    containers.append(run_like)
    run_like.wait(timeout=300)
    out = run_like.logs().decode(errors="replace")
    got = {r["url"]: r for r in map(json.loads, out.splitlines())}
    assert len(got) == 3, out
    target_r, private_r, gateway_r = (got[urls[k]] for k in ("target", "private", "gateway"))
    flows = upstream.logs().decode(errors="replace")
    log = egress.exec_run(["cat", "/logs/egress.jsonl"]).output.decode(errors="replace")

    # Ordinary traffic exits through the upstream, with the upstream's credentials.
    assert target_r["status"] == 200, target_r
    assert f"{target_name}:8000/?marker={u}" in flows, flows
    # The egress log keeps the URL without its query string, so typed secrets never reach it (17c96c0).
    assert f'"url": "http://{target_name}:8000/"' in log and '"status": 200' in log, log
    assert f"marker={u}" not in log, log

    # A name the egress resolves to a private address is refused before it reaches the upstream (review I2).
    assert private_r["status"] == 403 and "internal address 10.0.0.7" in private_r["body"], private_r
    assert f"priv-{u}" not in flows, flows

    # The gateway is reached directly, never through the upstream, and gets no upstream credentials (review I1).
    assert gateway_r["status"] == 200 and gateway_r["body"].startswith(f"GATEWAY /gateway/v1/models?marker=gw-{u}"), gateway_r
    assert "proxy-authorization" not in gateway_r["body"].lower(), gateway_r
    assert f"gw-{u}" not in flows and gateway_name not in flows, flows
    gw_line = next(json.loads(x) for x in log.splitlines() if f"gw-{u}" in x)
    assert gw_line["gateway"] is True and gw_line["status"] == 200, gw_line
