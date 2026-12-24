"""Session limits from the 2026-11-16 seed batch: per-desktop memory, slots a host's memory holds."""

from core.registry import get
from core.settings import Settings
from host_agent.docker_runner import DockerRunner
from host_agent.main import capped_slots, memory_slots

GB = 2**30


def test_cpu_desktop_memory_limit_is_3g():
    assert DockerRunner(client=object()).run_kwargs("x", get("hardware", "cpu"))["mem_limit"] == "3g"


def test_memory_slots():
    assert memory_slots(int(7.7 * GB)) == 4  # the 8 GB cloud server as Docker reports it
    assert memory_slots(16 * GB) == 9
    assert memory_slots(32 * GB) == 20
    assert memory_slots(51 * GB) == 33  # the PC's WSL limit
    assert memory_slots(2 * GB) == 1  # never 0


def test_capped_slots_lowers_only_what_memory_cannot_hold():
    assert capped_slots(5, 0, int(7.7 * GB)) == (4, 0)
    assert capped_slots(3, 0, int(7.7 * GB)) == (3, 0)
    assert capped_slots(6, 4, 51 * GB) == (6, 4)
    assert capped_slots(6, 4, 4 * GB) == (1, 1)  # GPU slots never exceed total slots
    assert capped_slots(12, 12, None) == (12, 12)  # Docker could not say: keep the settings


def test_host_memory_from_docker_info():
    class Client:
        def info(self):
            return {"MemTotal": 8 * GB}

    assert DockerRunner(client=Client()).host_memory() == 8 * GB
    assert DockerRunner(client=object()).host_memory() is None


def test_defaults():
    fresh = Settings(_env_file=None)
    assert fresh.max_cpu_runs == 0  # no cap besides the hosts' slots (tests/core/test_open_limits.py)
