"""CPU flag: a CPU computer at its cap for 30 minutes with the same screen and no activity is flagged, once."""

import asyncio
import json
import time

import core.slots  # noqa: F401  (registers options)
from core.hostproto import RunEventMsg
from host_agent import main as main_mod
from host_agent.cpu_watch import AT_CAP, SAMPLE_SECONDS, WINDOW_SECONDS, CpuWatch
from host_agent.docker_runner import DockerRunner
from host_agent.main import HostAgent, _Run
from host_agent.supervisor import RunSupervisor


def _feed(w, minutes, frac=1.0, screen="a", activity=-1.0, limit=2.0, start=0.0):
    out, cpu = [], 0.0
    for i in range(minutes + 1):
        now = start + 60.0 * i
        out.append(w.observe(now, cpu, limit, activity, lambda: screen))
        cpu += 60.0 * limit * frac
    return out


def test_constants():
    assert (WINDOW_SECONDS, AT_CAP, SAMPLE_SECONDS) == (1800.0, 0.9, 60.0)


def test_flags_once_after_30_minutes_at_cap():
    w = CpuWatch()
    res = _feed(w, 40)
    assert res.index(True) == 30 and res.count(True) == 1


def test_below_cap_never_flags():
    assert True not in _feed(CpuWatch(), 60, frac=0.8)


def test_screen_change_restarts_the_window():
    w = CpuWatch()
    screens = iter(["a"] * 20 + ["b"] * 40)
    cpu = 0.0
    flags = []
    for i in range(61):
        flags.append(w.observe(60.0 * i, cpu, 1.0, -1.0, lambda: next(screens)))
        cpu += 60.0
    assert flags.index(True) == 50


def test_activity_restarts_the_window():
    assert True not in _feed(CpuWatch(), 40, activity=1e9)


def test_no_screen_reading_never_flags():
    assert True not in _feed(CpuWatch(), 40, screen=None)


def test_screen_is_not_read_below_cap():
    calls = []
    w = CpuWatch()
    cpu = 0.0
    for i in range(5):
        w.observe(60.0 * i, cpu, 1.0, -1.0, lambda: calls.append(1) or "a")
        cpu += 30.0
    assert calls == []


class Runner:
    def __init__(self):
        self.calls = []

    def exec_wait(self, c, cmd, user="", workdir="/home/agent"):
        self.calls.append(cmd)
        return 0, b"{}"


def _sup(runner, **state) -> RunSupervisor:
    sup = RunSupervisor.__new__(RunSupervisor)
    sup.run_id = "r1"
    sup.runner = runner
    sup.container = "container"
    sup.harness = object()
    sup.finished = False
    sup._stop_seen = False
    sup._takeover = False
    sup.last_activity = 100.0
    for k, v in state.items():
        setattr(sup, k, v)
    return sup


async def test_shell_exec_is_not_activity_but_desktop_exec_is():
    out = json.dumps({"jsonrpc": "2.0", "id": 2, "result": {"content": []}})

    class R(Runner):
        def exec_wait(self, c, cmd, user="", workdir="/home/agent"):
            super().exec_wait(c, cmd)
            return 0, out.encode()

    sup = _sup(R())
    await sup.run_exec("shell", command="true", timeout_s=5)
    assert sup.last_activity == 100.0
    await sup.run_exec("desktop", tool="screenshot", arguments={}, timeout_s=5)
    assert sup.last_activity > 100.0


def test_new_supervisor_defaults():
    sup = RunSupervisor.__new__(RunSupervisor)
    assert sup.gpu is False


class FakeRunner:
    def cpu_sample(self, c):
        return self.cpu, 2.0

    def screen_hash(self, c):
        return "h" * 32


class FakeSup:
    def __init__(self, gpu):
        self.gpu = gpu
        self.container = "c"
        self.finished = False
        self.reported = False
        self.last_activity = -1.0

    def idle_and_finished(self):
        return False


async def _flags_after_40_minutes_at_cap():
    runner = FakeRunner()
    agent = HostAgent("h", "t", "ws://cp", 2, 1, runner=runner, uploader=object(), downloader=object(),
                      snapshot_downloader=object())
    agent.runs["cpu"] = _Run(FakeSup(False))
    for i in range(40):
        runner.cpu = 60.0 * 2.0 * i
        await agent.cpu_watch_once(60.0 * i)
    sent = list(agent.outbox._items)
    return [m for m in sent if isinstance(m, RunEventMsg) and m.kind == "cpu_flag"]


async def test_cpu_flag_is_not_sent_unless_switched_on(monkeypatch):
    """An older API stores an unknown event kind as an owner-visible run event, so the host sends cpu_flag only
    when SCRUTIFAI_CPU_FLAG_EVENTS=1 (final review FR5)."""
    monkeypatch.delenv("SCRUTIFAI_CPU_FLAG_EVENTS", raising=False)
    assert await _flags_after_40_minutes_at_cap() == []
    monkeypatch.setenv("SCRUTIFAI_CPU_FLAG_EVENTS", "0")
    assert await _flags_after_40_minutes_at_cap() == []
    monkeypatch.setenv("SCRUTIFAI_CPU_FLAG_EVENTS", "1")
    assert len(await _flags_after_40_minutes_at_cap()) == 1


async def test_host_agent_sends_one_cpu_flag_for_cpu_runs_only(monkeypatch):
    monkeypatch.setenv("SCRUTIFAI_CPU_FLAG_EVENTS", "1")
    runner = FakeRunner()
    agent = HostAgent("h", "t", "ws://cp", 2, 1, runner=runner, uploader=object(), downloader=object(),
                      snapshot_downloader=object())
    agent.runs["cpu"] = _Run(FakeSup(False))
    agent.runs["gpu"] = _Run(FakeSup(True))
    for i in range(40):
        runner.cpu = 60.0 * 2.0 * i
        await agent.cpu_watch_once(60.0 * i)
    sent = []
    while agent.outbox._items:
        sent.append(agent.outbox._items.popleft())
    flags = [m for m in sent if isinstance(m, RunEventMsg) and m.kind == "cpu_flag"]
    assert len(flags) == 1
    assert flags[0].run_id == "cpu" and flags[0].payload == {"minutes": 30, "cpus": 2.0}
    # a run that left is forgotten
    del agent.runs["cpu"]
    await agent.cpu_watch_once(3000.0)
    assert "cpu" not in agent._cpu_watches


class FakeContainer:
    def __init__(self, usage=None, nano=2_000_000_000, boom=False):
        self.attrs = {"HostConfig": {"NanoCpus": nano}}
        self._usage, self._boom = usage, boom

    def stats(self, stream=False, one_shot=False):
        if self._boom:
            raise RuntimeError("x")
        return {"cpu_stats": {"cpu_usage": {"total_usage": self._usage}}}


def test_cpu_sample():
    r = DockerRunner(client=object())
    assert r.cpu_sample(FakeContainer(usage=3_000_000_000)) == (3.0, 2.0)
    assert r.cpu_sample(FakeContainer(usage=1, nano=0)) is None
    assert r.cpu_sample(FakeContainer(boom=True)) is None


def test_screen_hash():
    r = DockerRunner(client=object())
    seen = []

    def ok(c, cmd, user="", workdir="/home/agent"):
        seen.append(cmd)
        return 0, b"0123456789abcdef0123456789abcdef  -\n"

    r.exec_wait = ok
    assert r.screen_hash("c") == "0123456789abcdef0123456789abcdef"
    assert seen[0][:2] == ["sh", "-c"] and "import -silent -window root" in seen[0][2]
    r.exec_wait = lambda c, cmd, user="", workdir="": (1, b"")
    assert r.screen_hash("c") is None
    r.exec_wait = lambda c, cmd, user="", workdir="": (0, b"junk")
    assert r.screen_hash("c") is None
