"""A locked run's desktop is view-only. Run with `pytest -m docker`."""

import time
import uuid

import pytest

import core.slots  # noqa: F401  (registers options)
from core.registry import get
from host_agent.docker_runner import DockerRunner

pytestmark = pytest.mark.docker


def _x11vnc(locked: bool) -> str:
    r = DockerRunner(wsl_gpu=False)
    run_id = f"t1-{uuid.uuid4().hex[:8]}"
    try:
        c = r.create(run_id, get("hardware", "cpu"), locked=locked)
        for _ in range(20):
            code, out = r.exec_wait(c, ["pgrep", "-a", "x11vnc"])
            if code == 0:
                return out.decode()
            time.sleep(0.5)
        raise AssertionError("x11vnc is not running")
    finally:
        r.destroy(run_id)


def test_locked_desktop_is_view_only():
    assert "-viewonly" in _x11vnc(locked=True)
    assert "-viewonly" not in _x11vnc(locked=False)
