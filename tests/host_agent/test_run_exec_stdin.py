"""RunExec.stdin: a shell command that reads a secret from its standard input (api/github.py gives a computer the
owner's GitHub token this way). The secret is the command's input and nothing else: it is in no argument of the
exec, in no reply and in no log line. A host agent from before this field ignores it and runs the command with no
input, which the command itself must notice."""

import asyncio
import json
import logging

import pytest

import core.slots  # noqa: F401  (registers options)
from core.hostproto import Reply, RunExec, parse
from host_agent import supervisor as sup_mod
from host_agent.supervisor import shell_cmd, shell_stdin_cmd
from tests.host_agent.test_run_exec import Runner, _agent, _sup

SECRET = "https://x-access-token:github_pat_MADEUP0000000000000000@github.com\n"


class StdinRunner(Runner):
    """Records what an exec with input was given."""

    def __init__(self, code=0, fail: Exception | None = None):
        super().__init__(code=code)
        self.fail = fail
        self.fed: list[tuple[list[str], bytes]] = []

    def exec_stdin(self, c, cmd, chunks):
        self.fed.append((cmd, b"".join(chunks)))
        if self.fail is not None:
            raise self.fail
        return self.code


def test_the_message_carries_stdin_and_has_none_by_default():
    msg = RunExec(req_id="q", run_id="r1", kind="shell", command="cat > f", stdin=SECRET, timeout_s=20)
    back = parse(msg.model_dump_json())
    assert isinstance(back, RunExec) and back.stdin == SECRET and back.command == "cat > f"
    plain = parse(RunExec(req_id="q", run_id="r1", kind="shell", command="ls").model_dump_json())
    assert plain.stdin is None


def test_a_host_from_before_a_new_field_still_reads_the_message():
    """An old host agent's RunExec has no `stdin`: a field it does not know is skipped, never a "bad message"."""
    raw = json.loads(RunExec(req_id="q", run_id="r1", kind="shell", command="ls").model_dump_json())
    raw["a_field_from_the_future"] = "x"
    assert isinstance(parse(json.dumps(raw)), RunExec)


def test_the_stdin_command_keeps_the_time_limit_and_reads_its_input():
    cmd = shell_stdin_cmd("cat > f", 12)
    assert cmd[0] == "bash" and cmd[-1] == "cat > f" and "12" in cmd  # the command is an argument, never script text
    assert "timeout" in cmd[2]
    assert "/dev/null" not in cmd[2].split(">")[0] and "</dev/null" not in cmd[2]  # its input stays open
    assert "bash -lc" not in cmd[2]  # no login shell: a profile script must not read the input first
    assert "</dev/null" in shell_cmd("ls", 12)[2]  # an ordinary command still has none


async def test_a_command_with_stdin_gets_it_as_input_and_in_no_argument():
    runner = StdinRunner(code=0)
    data = await _sup(runner).run_exec("shell", command="cat > f", stdin=SECRET, timeout_s=20)
    assert data == {"exit_code": 0, "output": "", "timed_out": False}
    [(cmd, fed)] = runner.fed
    assert fed == SECRET.encode()
    assert all("github_pat_" not in part for part in cmd) and cmd[-1] == "cat > f"
    assert runner.calls == []  # not the ordinary exec, whose command line would hold nothing to read


async def test_its_exit_code_and_time_out_come_back():
    assert (await _sup(StdinRunner(code=7)).run_exec("shell", command="x", stdin="s", timeout_s=5))["exit_code"] == 7
    out = await _sup(StdinRunner(code=124)).run_exec("shell", command="x", stdin="s", timeout_s=5)
    assert out["timed_out"] is True


async def test_empty_stdin_is_still_an_exec_with_input():
    runner = StdinRunner()
    await _sup(runner).run_exec("shell", command="cat > f", stdin="", timeout_s=5)
    assert runner.fed == [(shell_stdin_cmd("cat > f", 5), b"")] and runner.calls == []


async def test_stdin_is_for_a_shell_command_only():
    runner = StdinRunner()
    with pytest.raises(sup_mod.ExecRefused, match="shell"):
        await _sup(runner).run_exec("desktop", tool="screenshot", arguments={}, stdin=SECRET, timeout_s=5)
    assert runner.fed == [] and runner.calls == []


@pytest.mark.parametrize("state", [{"finished": True}, {"_stop_seen": True}, {"_takeover": True}, {"container": None}])
async def test_a_run_that_takes_no_command_takes_none_with_stdin(state):
    runner = StdinRunner()
    with pytest.raises(sup_mod.ExecRefused):
        await _sup(runner, **state).run_exec("shell", command="cat > f", stdin=SECRET, timeout_s=5)
    assert runner.fed == []


async def test_a_command_with_stdin_counts_as_one_of_the_runs_commands():
    import threading

    gate = threading.Event()

    class Slow(StdinRunner):
        def exec_stdin(self, c, cmd, chunks):
            gate.wait(5)
            return 0

    sup = _sup(Slow())
    running = [
        asyncio.create_task(sup.run_exec("shell", command="cat > f", stdin="s", timeout_s=10))
        for _ in range(sup_mod.EXEC_PER_RUN)
    ]
    await asyncio.sleep(0.1)
    with pytest.raises(sup_mod.ExecRefused, match="already running"):
        await sup.run_exec("shell", command="cat > f", stdin="s", timeout_s=10)
    gate.set()
    for t in running:
        assert (await t)["exit_code"] == 0
    assert sup._execs == 0


async def test_the_host_agent_passes_stdin_on_and_it_is_in_no_reply(caplog):
    caplog.set_level(logging.DEBUG)
    runner = StdinRunner(code=0)
    agent = _agent(_sup(runner, _execs=0))
    msg = RunExec(req_id="q1", run_id="r1", kind="shell", command="cat > f", stdin=SECRET, timeout_s=5)
    assert await agent.handle(msg.model_dump_json()) is None
    reply = await asyncio.wait_for(agent.outbox.get(), 2)
    assert isinstance(reply, Reply) and reply.ok and reply.data == {"exit_code": 0, "output": "", "timed_out": False}
    assert runner.fed[0][1] == SECRET.encode()
    assert "github_pat_" not in reply.model_dump_json()
    assert "github_pat_" not in "\n".join(r.getMessage() for r in caplog.records)


async def test_a_failing_exec_with_stdin_says_nothing_of_it(caplog):
    caplog.set_level(logging.DEBUG)
    runner = StdinRunner(fail=TimeoutError("['bash', '-c', '...'] in c1 still running 60 s after its stdin closed"))
    agent = _agent(_sup(runner, _execs=0))
    await agent.handle(RunExec(req_id="q2", run_id="r1", kind="shell", command="cat > f", stdin=SECRET).model_dump_json())
    reply = await asyncio.wait_for(agent.outbox.get(), 2)
    assert reply.ok is False and "TimeoutError" in reply.error
    assert "github_pat_" not in reply.model_dump_json()
    assert "github_pat_" not in "\n".join(r.getMessage() for r in caplog.records)
