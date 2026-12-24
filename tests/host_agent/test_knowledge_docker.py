"""The image ships /knowledge read-only. Run with `pytest -m docker`."""

import docker
import pytest

pytestmark = pytest.mark.docker

IMAGE = "scrutifai-desktop:v1"


def test_knowledge_readable_not_writable():
    client = docker.from_env()
    script = "grep -ril export /knowledge | head -n 3; touch /knowledge/x 2>/dev/null; echo touch_rc=$?"
    out = client.containers.run(
        IMAGE,
        ["-c", script],
        entrypoint="bash",
        network_mode="none",
        read_only=True,
        security_opt=["no-new-privileges"],
        pids_limit=4096,
        tmpfs={"/tmp": "rw,noexec,size=64m", "/home/agent": "rw,noexec,size=64m,uid=1000"},
        remove=True,
    ).decode()
    lines = out.strip().splitlines()
    assert lines[-1] != "touch_rc=0", "touch /knowledge/x succeeded"
    assert lines[-1].startswith("touch_rc="), out
    found = [line for line in lines[:-1] if line.startswith("/knowledge/")]
    assert found, f"grep -ril export found nothing: {out!r}"
