"""RunExec: the host runs one shell command or one desktop tool inside a live run's container for the Claude Code
connector, and replies with the result in `Reply.data`. The reply goes out through the outbox, so a long command
never holds up the host's other commands."""

import asyncio
import json

import pytest

import core.slots  # noqa: F401  (registers options)
from core.hostproto import Reply, RunExec, parse
from host_agent import supervisor as sup_mod
from host_agent.main import HostAgent
from host_agent.supervisor import RunSupervisor, desktop_cmd, parse_desktop_reply, shell_cmd


class Runner:
    def __init__(self, code=0, out=b""):
        self.code = code
        self.out = out
        self.calls: list[list[str]] = []

    def exec_wait(self, c, cmd, user="", workdir="/home/agent"):
        self.calls.append(cmd)
        return self.code, self.out


def _sup(runner, **state) -> RunSupervisor:
    sup = RunSupervisor.__new__(RunSupervisor)
    sup.run_id = "r1"
    sup.runner = runner
    sup.container = "container"
    sup.harness = object()
    sup.finished = False
    sup._stop_seen = False
    sup._takeover = False
    for k, v in state.items():
        setattr(sup, k, v)
    return sup


def test_message_round_trip():
    msg = RunExec(req_id="q", run_id="r1", kind="desktop", tool="click", arguments={"x": 1, "y": 2}, timeout_s=30)
    back = parse(msg.model_dump_json())
    assert isinstance(back, RunExec) and back.arguments == {"x": 1, "y": 2}
    reply = parse(Reply(req_id="q", ok=True, data={"exit_code": 0}).model_dump_json())
    assert reply.data == {"exit_code": 0}
    assert parse(Reply(req_id="q", ok=True).model_dump_json()).data is None


def test_shell_cmd_limits_time_and_output():
    cmd = shell_cmd("echo hi; rm -rf ~/x", 12)
    assert cmd[0] == "bash"
    assert "echo hi; rm -rf ~/x" == cmd[-1]  # an argument, never part of the script text
    assert "12" in cmd
    assert "tail -c" in cmd[2]


def test_desktop_cmd_pipes_initialize_and_one_call():
    cmd = desktop_cmd("click", {"x": 5, "y": 6}, 40)
    init, call = json.loads(cmd[-2]), json.loads(cmd[-1])
    assert init["method"] == "initialize"
    assert call["method"] == "tools/call" and call["params"] == {"name": "click", "arguments": {"x": 5, "y": 6}}
    assert "/opt/desk/desktop_mcp.py" in cmd[2]
    assert "40" in cmd


def test_parse_desktop_reply_finds_the_call_result():
    lines = [
        json.dumps({"jsonrpc": "2.0", "id": 1, "result": {"protocolVersion": "x"}}),
        "Gtk-WARNING: noise on stderr",
        json.dumps({"jsonrpc": "2.0", "id": 2, "result": {"content": [{"type": "text", "text": "ok"}]}}),
    ]
    assert parse_desktop_reply("\n".join(lines).encode()) == {"content": [{"type": "text", "text": "ok"}]}


def test_parse_desktop_reply_error_and_nothing():
    err = json.dumps({"jsonrpc": "2.0", "id": 2, "error": {"code": -32601, "message": "nope"}}).encode()
    assert parse_desktop_reply(err) == {"content": [{"type": "text", "text": "Error: nope"}], "isError": True}
    with pytest.raises(RuntimeError):
        parse_desktop_reply(b"Traceback: boom")


async def test_run_exec_shell_returns_code_and_tail():
    runner = Runner(code=3, out=b"x" * 30_000 + b"END")
    data = await _sup(runner).run_exec("shell", command="false", timeout_s=10)
    assert data["exit_code"] == 3
    assert data["output"].endswith("END")
    assert len(data["output"]) == sup_mod.EXEC_OUTPUT_MAX
    assert data["timed_out"] is False


async def test_run_exec_shell_timeout_is_reported():
    data = await _sup(Runner(code=124, out=b"")).run_exec("shell", command="sleep 99", timeout_s=1)
    assert data["timed_out"] is True


async def test_run_exec_desktop_returns_the_tool_result():
    out = json.dumps({"jsonrpc": "2.0", "id": 2, "result": {"content": [{"type": "image", "data": "QQ==", "mimeType": "image/jpeg"}]}})
    data = await _sup(Runner(out=out.encode())).run_exec("desktop", tool="screenshot", arguments={}, timeout_s=30)
    assert data == {"result": {"content": [{"type": "image", "data": "QQ==", "mimeType": "image/jpeg"}]}}


@pytest.mark.parametrize(
    "state, reason",
    [
        ({"finished": True}, "ended"),
        ({"_stop_seen": True}, "stopping"),
        ({"_takeover": True}, "user has control"),
        ({"harness": None}, "not started"),
        ({"container": None}, "not started"),
    ],
)
async def test_run_exec_refused(state, reason):
    runner = Runner()
    with pytest.raises(sup_mod.ExecRefused, match=reason):
        await _sup(runner, **state).run_exec("shell", command="ls", timeout_s=5)
    assert runner.calls == []


async def test_run_exec_caps_commands_per_run():
    import threading

    gate = threading.Event()

    class Slow(Runner):
        def exec_wait(self, c, cmd, user="", workdir="/home/agent"):
            gate.wait(5)
            return 0, b"ok"

    sup = _sup(Slow(code=0, out=b""))
    running = [asyncio.create_task(sup.run_exec("shell", command="sleep 1", timeout_s=10)) for _ in range(sup_mod.EXEC_PER_RUN)]
    await asyncio.sleep(0.1)
    with pytest.raises(sup_mod.ExecRefused, match="already running"):
        await sup.run_exec("shell", command="echo", timeout_s=10)
    gate.set()
    for t in running:
        assert (await t)["exit_code"] == 0
    assert sup._execs == 0
    assert (await sup.run_exec("shell", command="echo", timeout_s=10))["exit_code"] == 0


async def test_desktop_finish_is_never_relayed():
    with pytest.raises(sup_mod.ExecRefused):
        await _sup(Runner()).run_exec("desktop", tool="finish", arguments={}, timeout_s=5)


class FakeSup:
    def __init__(self, result=None, error=None, delay=0.0):
        self.run_id = "r1"
        self.finished = False
        self.reported = False
        self.result = result
        self.error = error
        self.delay = delay

    async def run_exec(self, kind, command="", tool="", arguments=None, timeout_s=30):
        await asyncio.sleep(self.delay)
        if self.error is not None:
            raise self.error
        return self.result


class _Run:
    def __init__(self, sup):
        self.sup = sup
        self.queue = asyncio.Queue()
        self.busy = False

    def idle_and_finished(self):
        return False


def _agent(sup) -> HostAgent:
    agent = HostAgent("h", "t", "ws://cp", 1, 0, runner=object(), uploader=object(), downloader=object(), snapshot_downloader=object())
    agent.runs["r1"] = _Run(sup)
    return agent


async def test_host_agent_replies_through_the_outbox():
    agent = _agent(FakeSup(result={"exit_code": 0, "output": "hi"}, delay=0.05))
    msg = RunExec(req_id="q1", run_id="r1", kind="shell", command="echo hi", timeout_s=5)
    assert await agent.handle(msg.model_dump_json()) is None  # no reply on the command loop
    reply = await asyncio.wait_for(agent.outbox.get(), 2)
    assert isinstance(reply, Reply) and reply.req_id == "q1" and reply.ok and reply.data == {"exit_code": 0, "output": "hi"}


async def test_host_agent_refusal_and_unknown_run():
    agent = _agent(FakeSup(error=sup_mod.ExecRefused("the user has control")))
    await agent.handle(RunExec(req_id="q2", run_id="r1", kind="shell", command="ls").model_dump_json())
    reply = await asyncio.wait_for(agent.outbox.get(), 2)
    assert reply.ok is False and "user has control" in reply.error
    await agent.handle(RunExec(req_id="q3", run_id="nope", kind="shell", command="ls").model_dump_json())
    reply = await asyncio.wait_for(agent.outbox.get(), 2)
    assert reply.ok is False and reply.error == "unknown run"
