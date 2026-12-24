"""The base image starts the way the host agent starts a computer and passes its smoke test.

Run with `pytest -m docker tests/images/test_base_docker.py` after
`docker build -f images/base/Dockerfile -t scrutifai-desktop-base:dev images`.
SCRUTIFAI_TEST_DESKTOP_IMAGE names another image to check (a local image built on the base, with packs)."""

import os

import docker
import pytest

import host_agent.docker_runner as dr
from core.slots.hardware.profiles import HardwareProfile

pytestmark = pytest.mark.docker

IMAGE = os.environ.get("SCRUTIFAI_TEST_DESKTOP_IMAGE", "scrutifai-desktop-base:dev")
NAME = "t9-base-smoke"


@pytest.fixture
def computer(monkeypatch):
    """A container with the host agent's own options (DockerRunner.run_kwargs), but on no network: the test must not
    join the egress container of a running install."""
    client = docker.from_env()
    monkeypatch.setattr(dr, "IMAGE", IMAGE)
    runner = dr.DockerRunner(client=client, noexec=True)
    kw = runner.run_kwargs("smoke", HardwareProfile("cpu", 4, "4g", False))
    kw.pop("network")
    kw.update(name=NAME, network_mode="none", labels={"scrutifai.t9": "smoke"})
    assert kw["read_only"] and kw["user"] == "1000:1000" and "noexec" in kw["tmpfs"]["/home/agent"]
    try:
        client.containers.get(NAME).remove(force=True)
    except docker.errors.NotFound:
        pass
    c = client.containers.run(**kw)
    try:
        runner._wait_ready(c)
        yield runner, c
    finally:
        c.remove(force=True)


def test_ready_desktop_and_smoke(computer):
    runner, c = computer
    code, out = runner.exec_wait(c, ["bash", "/opt/desk/smoke.sh"])
    text = out.decode(errors="replace")
    assert code == 0, text
    assert "OK desktop" in text and "OK desktop-tools" in text and "OK app-list" in text
    assert "FAIL" not in text


def test_no_certificate_and_no_proxy_setting_in_the_base(computer):
    if IMAGE != "scrutifai-desktop-base:dev":
        pytest.skip("only the base image is without a certificate")
    runner, c = computer
    code, out = runner.exec_wait(c, ["sh", "-c", "ls /usr/local/share/ca-certificates/ | wc -l; "
                                     "certutil -d sql:$HOME/.pki/nssdb -L | grep -c scrutifai; env | grep -ci _proxy"])
    assert out.decode().split() == ["0", "0", "0"], out
