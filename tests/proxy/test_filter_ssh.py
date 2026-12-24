from types import SimpleNamespace

import pytest
from mitmproxy import connection
from mitmproxy.proxy import layers
from mitmproxy.proxy.context import Context
from mitmproxy.test import taddons, tflow

from proxy.filter import PINNED, SSH_ENDPOINTS
from tests.proxy.test_filter import Clock, make_addon


@pytest.fixture
def addon(tmp_path):
    f = make_addon(Clock(), tmp_path / "egress.jsonl")
    with taddons.context(f) as tctx:
        f.tctx = tctx
        yield f


def _nl(tctx, host, port, data, pinned=None):
    client = tflow.tclient_conn()
    ctx_ = Context(client, tctx.options)
    ctx_.server = connection.Server(address=(host, port))
    if pinned:
        setattr(ctx_.server, PINNED, pinned)
    return SimpleNamespace(context=ctx_, layer="builtin", data_client=lambda: data)


def test_endpoints_are_exactly_the_three():
    assert SSH_ENDPOINTS == {("ssh.github.com", 443), ("altssh.gitlab.com", 443), ("altssh.bitbucket.org", 443)}


@pytest.mark.parametrize("host,port,data,pinned,raw", [
    ("ssh.github.com", 443, b"SSH-2.0-OpenSSH_9.6\r\n", None, True),
    ("140.82.112.36", 443, b"SSH-2.0-OpenSSH_9.6\r\n", ("140.82.112.36", "ssh.github.com"), True),
    ("altssh.gitlab.com", 443, b"SSH-2.0-x\r\n", None, True),
    ("altssh.bitbucket.org", 443, b"SSH-2.0-x\r\n", None, True),
    ("SSH.GitHub.com.", 443, b"SSH-2.0-x\r\n", None, True),
    ("ssh.github.com", 443, b"\x16\x03\x01\x02\x00", None, False),   # TLS
    ("ssh.github.com", 80, b"SSH-2.0-x\r\n", None, False),
    ("example.com", 443, b"SSH-2.0-x\r\n", None, False),
    ("140.82.112.36", 443, b"SSH-2.0-x\r\n", ("140.82.112.36", "example.com"), False),
])
def test_ssh_passthrough_only_for_endpoints_and_banner(addon, host, port, data, pinned, raw):
    nl = _nl(addon.tctx, host, port, data, pinned)
    addon.next_layer(nl)
    if raw:
        assert isinstance(nl.layer, layers.TCPLayer)
        assert nl.layer.flow is None  # ignore=True: no flow is recorded
    else:
        assert nl.layer == "builtin"


@pytest.mark.parametrize("data", [b"", b"S", b"SS", b"SSH"])
def test_partial_banner_defers_the_decision(addon, data):
    # mitmproxy asks again when more client data arrives, only while nextlayer.layer is falsy
    nl = _nl(addon.tctx, "ssh.github.com", 443, data)
    addon.next_layer(nl)
    assert nl.layer is None


@pytest.mark.parametrize("host,data", [("example.com", b"SS"), ("ssh.github.com", b"GE"), ("ssh.github.com", b"SSX")])
def test_partial_banner_elsewhere_keeps_builtin(addon, host, data):
    nl = _nl(addon.tctx, host, 443, data)
    addon.next_layer(nl)
    assert nl.layer == "builtin"


def test_next_layer_error_leaves_layer_unchanged(addon):
    nl = _nl(addon.tctx, "ssh.github.com", 443, b"SSH-2.0-x\r\n")
    nl.context.server = None
    addon.next_layer(nl)
    assert nl.layer == "builtin"
