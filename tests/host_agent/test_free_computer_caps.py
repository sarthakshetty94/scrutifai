"""A free computer's CPU, memory and process caps (core/abuse.py -> StartRun -> the host agent -> Docker)."""

import pytest

from core.registry import get
from core.slots.hardware.profiles import memory_bytes, with_caps
from host_agent.docker_runner import DockerRunner
from tests.host_agent import test_supervisor as ts


def test_memory_bytes():
    assert memory_bytes("3g") == 3 * 1024**3
    assert memory_bytes("512m") == 512 * 1024**2
    assert memory_bytes("1024") == 1024
    with pytest.raises(ValueError):
        memory_bytes("lots")


def test_caps_only_ever_lower():
    cpu = get("hardware", "cpu")
    capped = with_caps(cpu, cpus=2.0, memory="2g", pids=1024)
    assert (capped.cpus, capped.memory, capped.pids) == (2.0, "2g", 1024)
    same = with_caps(cpu, cpus=64, memory="64g", pids=100_000)
    assert (same.cpus, same.memory, same.pids) == (cpu.cpus, cpu.memory, cpu.pids)
    assert with_caps(cpu) == cpu
    assert with_caps(cpu, memory="nonsense").memory == cpu.memory


def test_docker_gets_the_caps():
    kw = DockerRunner(client=object()).run_kwargs("x", with_caps(get("hardware", "cpu"), cpus=1.5, memory="2g", pids=512))
    assert kw["nano_cpus"] == 1_500_000_000 and kw["mem_limit"] == "2g" and kw["pids_limit"] == 512
    plain = DockerRunner(client=object()).run_kwargs("x", get("hardware", "cpu"))
    assert plain["pids_limit"] == 4096


async def test_supervisor_applies_the_start_caps(monkeypatch):
    seen = {}
    real = ts.FakeRunner.create

    def create(self, run_id, profile, locked=False):
        seen["profile"] = profile
        return real(self, run_id, profile, locked)

    monkeypatch.setattr(ts.FakeRunner, "create", create)
    sup, *_ = ts._make()
    sup.msg = sup.msg.model_copy(update={"cpus": 2.0, "memory": "2g", "pids_limit": 1024})
    await sup.start()
    p = seen["profile"]
    assert (p.cpus, p.memory, p.pids) == (2.0, "2g", 1024)
