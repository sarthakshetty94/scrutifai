import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DOCKERFILE = (ROOT / "images/linux-desktop-v1/Dockerfile").read_text(encoding="utf-8")
SSH_CONF = ROOT / "images/linux-desktop-v1/ssh/scrutifai.conf"
KNOWN = ROOT / "images/linux-desktop-v1/ssh/ssh_known_hosts"


def test_dev_tools_are_pinned():
    for arg in ["TYPESCRIPT_VERSION", "PNPM_VERSION", "UV_VERSION", "GO_VERSION"]:
        assert re.search(rf"^ARG {arg}=\d+\.\d+\.\d+$", DOCKERFILE, re.M), arg
    for arg in ["UV_SHA256", "GO_SHA256"]:
        assert re.search(rf"^ARG {arg}=[0-9a-f]{{64}}$", DOCKERFILE, re.M), arg
    assert "openssh-client" in DOCKERFILE and "netcat-openbsd" in DOCKERFILE


def test_dev_layer_sits_before_the_look_layer():
    dev = DOCKERFILE.index("ARG TYPESCRIPT_VERSION")
    assert DOCKERFILE.index("FROM node:22-trixie-slim") < dev < DOCKERFILE.index('# The desktop look "L1 Clear light"')


def test_ssh_config_routes_git_hosts_through_the_proxy():
    from proxy.filter import SSH_ENDPOINTS

    text = SSH_CONF.read_text(encoding="utf-8")
    for host, _port in SSH_ENDPOINTS:
        assert f"HostName {host}" in text
    assert "ProxyCommand /usr/bin/nc -X connect -x scrutifai-egress:8080 %h %p" in text
    assert "StrictHostKeyChecking yes" in text and text.count("Port 443") == 3


def test_known_hosts_pin_each_endpoint():
    lines = KNOWN.read_text(encoding="utf-8").splitlines()
    for host in ["[ssh.github.com]:443", "[altssh.gitlab.com]:443", "[altssh.bitbucket.org]:443"]:
        assert any(l.startswith(host + " ssh-") for l in lines), host
