"""What a computer is sent when it becomes ready in a team with GitHub repositories (api/github.py `set_up`): the
token on a command's standard input and nowhere else, git's set-up, the copying in the background, and one plain
system line for what could not be copied. The computer is faked (a hub that answers each command), no test calls
github.com, and the token is made up. The shell text itself is run in a real bash with a made-up `git` where this
machine has one: nothing is copied from anywhere."""

import asyncio
import base64
import logging
import os
import shutil
import subprocess
import sys
import time
import uuid

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from api import github as github_mod
from api import hosts as hosts_mod
from core.extensions import ext
from core.hostproto import Reply, RunExec, RunStatus
from core.settings import settings
from db.models import Host, Run, RunEvent, Team, TeamMessage
from tests.api.test_github import OTHER, SECRET, TOKEN, FakeGitHub
from tests.api.test_mcp import FakeHub, _settings, hub  # noqa: F401  (fixtures)
from tests.api.test_teams_v2 import H, _new, _running, _teams_on  # noqa: F401

REPOS = ["octocat/hello-world", "acme/site"]
LINE = f"https://x-access-token:{TOKEN}@github.com\n"


class Computer:
    """A hub whose one computer answers each command. `clones`: what the copying ends as, per repository number
    (state, git's words). Keeps every message it got, so a test can read all that crossed to the host."""

    def __init__(self):
        self.msgs: list[RunExec] = []
        self.clones: dict[int, tuple[str, str]] = {}
        self.cred_exit = 0
        self.start_exit = 0
        self.error: str | None = None  # every command is refused with this
        self.errors: list[str] = []  # or the next ones, one each
        self.gone = False  # the host is away

    async def command(self, host_name, msg, timeout=None):
        self.msgs.append(msg)
        if self.gone:
            raise hosts_mod.HostError("host h1 is not connected")
        if self.errors:
            return Reply(req_id=msg.req_id, ok=False, error=self.errors.pop(0))
        if self.error is not None:
            return Reply(req_id=msg.req_id, ok=False, error=self.error)
        if msg.stdin is not None:
            return Reply(req_id=msg.req_id, ok=True, data={"exit_code": self.cred_exit, "output": "", "timed_out": False})
        if "nohup" in msg.command:
            return Reply(req_id=msg.req_id, ok=True, data={"exit_code": self.start_exit, "output": "", "timed_out": False})
        out = "".join(
            f"{i} {how} {base64.b64encode(said.encode()).decode()}\n" for i, (how, said) in sorted(self.clones.items())
        )
        return Reply(req_id=msg.req_id, ok=True, data={"exit_code": 0, "output": out, "timed_out": False})

    @property
    def commands(self) -> list[str]:
        return [m.command for m in self.msgs]

    def everything(self) -> str:
        """All that went to the host except the standard input of a command."""
        return "\n".join(m.model_dump_json(exclude={"stdin"}) for m in self.msgs)


@pytest.fixture(autouse=True)
def gh(monkeypatch):
    fake = FakeGitHub()
    monkeypatch.setattr(github_mod, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(fake.handler)))
    monkeypatch.setattr(settings, "local_token", SECRET)
    monkeypatch.setattr(github_mod, "POLL_S", 0.0)
    monkeypatch.setattr(github_mod, "BUSY_WAIT_S", 0.0)
    return fake


@pytest.fixture
def pc():
    return Computer()


async def _team(client, db, repos=REPOS, token=TOKEN, running=True):
    """A team with repositories whose Lead's computer runs. Returns (sessions, the Lead's run id, the team id)."""
    if token is not None:
        r = await client.put("/account/github", json={"token": token}, headers=H)
        assert r.status_code == 200, r.text
    team = await _new(client, db, **({"repos": repos} if repos is not None else {}))
    if running:
        await _running(db, team["id"])
    host = (await db.execute(select(Host.id).where(Host.name == "h1"))).scalar_one()
    await db.execute(update(Run).where(Run.team_id == uuid.UUID(team["id"])).values(host_id=host))
    await db.commit()
    lead = next(m for m in team["members"] if m["label"] == "Lead")
    return async_sessionmaker(db.bind, expire_on_commit=False), uuid.UUID(lead["run_id"]), team["id"]


async def _lines(db) -> list[str]:
    rows = (await db.execute(
        select(TeamMessage.text).where(TeamMessage.sender == "system").order_by(TeamMessage.id)
        .execution_options(populate_existing=True)
    )).scalars().all()
    await db.commit()
    return [t for t in rows if "GitHub" in t or "git" in t or "repositor" in t]


# -- what the computer is sent (G4) --------------------------------------------------------------------


async def test_the_token_reaches_the_computer_on_standard_input_and_nowhere_else(client, db, hub, pc, caplog):
    sessions, run_id, _ = await _team(client, db)
    pc.clones = {0: ("ok", ""), 1: ("ok", "")}
    before = len((await db.execute(select(RunEvent))).scalars().all())
    with caplog.at_level(logging.DEBUG):
        await github_mod.set_up(sessions, pc, run_id)
    cred, start, poll = pc.msgs
    assert cred.stdin == LINE and cred.command == github_mod.CRED_COMMAND
    assert start.stdin is None and poll.stdin is None
    assert all(m.kind == "shell" and m.run_id == str(run_id) for m in pc.msgs)
    assert all(m.timeout_s <= 55 for m in pc.msgs)
    # the token is in no command line and no other part of a message
    assert TOKEN not in pc.everything()
    assert "x-access-token" not in pc.everything()
    assert TOKEN not in caplog.text
    # nothing for people was written, and no event: these are the server's own commands
    assert await _lines(db) == []
    assert len((await db.execute(select(RunEvent))).scalars().all()) == before
    await db.commit()


async def test_git_is_set_up_for_github_only_with_the_owners_name(client, db, hub, pc):
    sessions, run_id, _ = await _team(client, db)
    pc.clones = {0: ("ok", ""), 1: ("exists", "")}
    await github_mod.set_up(sessions, pc, run_id)
    start = pc.commands[1]
    assert "git config --global --replace-all credential.https://github.com.helper" in start
    assert "'store --file=/home/agent/.scrutifai/github-credentials'" in start
    assert "git config --global user.name octo-owner" in start
    assert "git config --global user.email 4242+octo-owner@users.noreply.github.com" in start
    # the helper is for github.com only: no helper for every site
    assert "credential.helper" not in start
    # each repository and its folder name are arguments of the copying script, in order
    assert start.rstrip().endswith("octocat/hello-world hello-world acme/site site >/dev/null 2>&1 &")
    assert "nohup bash -c" in start
    # the copying asks github.com by a plain address: no name, no token
    assert 'git clone --quiet -- "https://github.com/$1.git"' in github_mod.CLONE_SCRIPT
    assert "@" not in github_mod.CLONE_SCRIPT
    assert "GIT_TERMINAL_PROMPT=0" in github_mod.CLONE_SCRIPT
    # a folder that is there is left alone
    assert 'if [ -e "$d" ]; then echo exists' in github_mod.CLONE_SCRIPT
    assert await _lines(db) == []  # "exists" is no failure


async def test_the_credential_command_keeps_the_file_private(client, db, hub, pc):
    cmd = github_mod.CRED_COMMAND
    assert cmd.startswith("umask 077;")
    assert "chmod 600" in cmd and "/home/agent/.scrutifai/github-credentials" in cmd
    assert "cat >" in cmd  # it reads its standard input: nothing is echoed
    assert "echo" not in cmd and "printf" not in cmd
    assert github_mod.credential_line(TOKEN) == LINE


async def test_without_a_token_public_repositories_are_copied_and_no_helper_is_left(client, db, hub, pc):
    sessions, run_id, _ = await _team(client, db, token=None)
    pc.clones = {0: ("ok", ""), 1: ("ok", "")}
    await github_mod.set_up(sessions, pc, run_id)
    start, poll = pc.msgs
    assert all(m.stdin is None for m in pc.msgs)
    assert "git config --global --unset-all credential.https://github.com.helper" in start.command
    assert "rm -f -- /home/agent/.scrutifai/github-credentials" in start.command
    assert "user.name" not in start.command and "user.email" not in start.command
    assert "octocat/hello-world hello-world acme/site site" in start.command
    assert await _lines(db) == []


async def test_a_private_repository_without_a_token_gets_one_plain_line(client, db, hub, pc):
    sessions, run_id, _ = await _team(client, db, token=None)
    pc.clones = {
        0: ("ok", ""),
        1: ("failed", "fatal: could not read Username for 'https://github.com': terminal prompts disabled\n"),
    }
    await github_mod.set_up(sessions, pc, run_id)
    assert await _lines(db) == [
        "Lead could not copy acme/site from GitHub: it is private or does not exist. For a private repository, save "
        "a GitHub token on the Account page: it is copied then."
    ]


async def test_a_failed_copy_names_the_repository_and_never_the_token(client, db, hub, pc, caplog):
    sessions, run_id, _ = await _team(client, db)
    pc.clones = {
        0: ("failed", f"remote: Repository not found.\nfatal: repository 'https://x-access-token:{TOKEN}@github.com/"
                      "octocat/hello-world.git/' not found\n"),
        1: ("failed", f"fatal: weird thing {OTHER} at https://someone:hunter2@github.com/acme/site.git\n"),
    }
    with caplog.at_level(logging.DEBUG):
        await github_mod.set_up(sessions, pc, run_id)
    lines = await _lines(db)
    assert lines == [
        "Lead could not copy octocat/hello-world from GitHub: GitHub did not let the saved token read it, or it does "
        "not exist. Check the name, and that the token may read this repository.",
        "Lead could not copy acme/site from GitHub: git said: fatal: weird thing *** at "
        "https://***@github.com/acme/site.git",
    ]
    for text in (*lines, caplog.text, pc.everything()):
        assert TOKEN not in text and OTHER not in text and "hunter2" not in text


async def test_a_failed_copy_does_not_stop_the_others_or_the_computer(client, db, hub, pc):
    sessions, run_id, team_id = await _team(client, db)
    polls = {"n": 0}
    real = pc.command

    async def slow(host_name, msg, timeout=None):
        if msg.stdin is None and "nohup" not in msg.command:
            polls["n"] += 1
            pc.clones = {0: ("failed", "fatal: unable to access: Could not resolve host: github.com\n")}
            if polls["n"] >= 3:
                pc.clones[1] = ("ok", "")
        return await real(host_name, msg, timeout)

    pc.command = slow
    await github_mod.set_up(sessions, pc, run_id)
    assert polls["n"] == 3  # it looked until the second one ended
    assert await _lines(db) == [  # one line, once
        "Lead could not copy octocat/hello-world from GitHub: GitHub could not be reached from the computer."
    ]
    run = await db.get(Run, run_id, populate_existing=True)
    assert run.status == "running"
    await db.commit()


async def test_a_host_from_before_this_feature_gets_a_plain_line_and_public_copies(client, db, hub, pc):
    sessions, run_id, _ = await _team(client, db)
    pc.cred_exit = github_mod.OLD_HOST_EXIT
    pc.clones = {0: ("ok", ""), 1: ("ok", "")}
    await github_mod.set_up(sessions, pc, run_id)
    assert await _lines(db) == [
        "Lead could not be given the GitHub token: this PC's ScrutifAI is older than this feature and needs an "
        "update. Public repositories are copied all the same."
    ]
    start = pc.commands[1]
    assert "--unset-all" in start and "store --file" not in start
    assert TOKEN not in pc.everything()


async def test_a_computer_that_cannot_keep_the_token_says_so(client, db, hub, pc):
    sessions, run_id, _ = await _team(client, db)
    pc.cred_exit = 6
    pc.clones = {0: ("ok", ""), 1: ("ok", "")}
    await github_mod.set_up(sessions, pc, run_id)
    assert await _lines(db) == [
        "Lead could not be given the GitHub token: its computer could not keep it. Public repositories are copied "
        "all the same."
    ]


async def test_git_that_cannot_be_set_up_gets_one_line_and_no_copying(client, db, hub, pc):
    sessions, run_id, _ = await _team(client, db)
    pc.start_exit = 9
    await github_mod.set_up(sessions, pc, run_id)
    assert len(pc.msgs) == 2  # no look at a copying that never started
    (line,) = await _lines(db)
    assert line.startswith("Lead could not set git up for the team's repositories: ")


async def test_a_computer_that_stopped_is_left_alone_without_a_line(client, db, hub, pc, caplog):
    sessions, run_id, _ = await _team(client, db)
    pc.error = "the run is not running"
    with caplog.at_level(logging.DEBUG):
        await github_mod.set_up(sessions, pc, run_id)
    assert len(pc.msgs) == 1 and await _lines(db) == []
    assert TOKEN not in caplog.text

    pc.msgs.clear()
    pc.error, pc.gone = None, True
    await github_mod.set_up(sessions, pc, run_id)  # the host is away: the same
    assert len(pc.msgs) == 1 and await _lines(db) == []


async def test_a_busy_computer_is_asked_again(client, db, hub, pc):
    sessions, run_id, _ = await _team(client, db)
    pc.errors = ["the owner has control of the desktop", "another command is already running"]
    pc.clones = {0: ("ok", ""), 1: ("ok", "")}
    await github_mod.set_up(sessions, pc, run_id)
    assert [m.stdin for m in pc.msgs[:3]] == [LINE, LINE, LINE]  # the same command, three times
    assert len(pc.msgs) == 5 and await _lines(db) == []


async def test_a_computer_busy_for_too_long_gets_a_plain_line(client, db, hub, pc, monkeypatch):
    sessions, run_id, _ = await _team(client, db)
    monkeypatch.setattr(github_mod, "BUSY_TRIES", 3)
    pc.error = "the owner has control of the desktop"
    await github_mod.set_up(sessions, pc, run_id)
    assert len(pc.msgs) == 3
    assert await _lines(db) == [
        "Lead was busy for too long, so the team's repositories were not copied to it. Ask its agent to copy them, "
        "or stop the team and start it again."
    ]


async def test_a_copy_that_never_ends_gets_one_line_and_the_looking_stops(client, db, hub, pc, monkeypatch):
    sessions, run_id, _ = await _team(client, db)
    monkeypatch.setattr(github_mod, "CLONE_MAX_S", -1)
    pc.clones = {0: ("ok", "")}
    await github_mod.set_up(sessions, pc, run_id)
    assert len(pc.msgs) == 3
    (line,) = await _lines(db)
    assert line.startswith("Lead is still copying acme/site from GitHub after ")
    assert "/home/agent/repos/site" in line


# -- when nothing is sent ------------------------------------------------------------------------------


async def test_a_team_without_repositories_sends_its_computers_nothing(client, db, hub, pc):
    sessions, run_id, _ = await _team(client, db, repos=None)
    await github_mod.set_up(sessions, pc, run_id)
    assert pc.msgs == []


async def test_a_computer_that_does_not_run_or_a_stopped_team_is_sent_nothing(client, db, hub, pc):
    sessions, run_id, team_id = await _team(client, db, running=False)
    await github_mod.set_up(sessions, pc, run_id)
    assert pc.msgs == []
    await _running(db, team_id)
    await db.execute(update(Team).where(Team.id == uuid.UUID(team_id)).values(stopped_at=Team.created_at))
    await db.commit()
    await github_mod.set_up(sessions, pc, run_id)
    assert pc.msgs == []
    await github_mod.set_up(sessions, pc, uuid.uuid4())  # no such computer
    assert pc.msgs == []


async def test_the_hosted_edition_sends_nothing(client, db, hub, pc, monkeypatch):
    sessions, run_id, _ = await _team(client, db)
    monkeypatch.setattr(ext, "loaded", "hosted")
    await github_mod.set_up(sessions, pc, run_id)
    github_mod.set_up_soon(sessions, pc, run_id)
    await asyncio.sleep(0)
    assert pc.msgs == [] and not github_mod._TASKS


async def test_a_token_that_can_no_longer_be_read_is_as_no_token(client, db, hub, pc, monkeypatch):
    sessions, run_id, _ = await _team(client, db)
    monkeypatch.setattr(settings, "local_token", "t" * 40)  # the install's secret changed
    pc.clones = {0: ("ok", ""), 1: ("ok", "")}
    await github_mod.set_up(sessions, pc, run_id)
    assert all(m.stdin is None for m in pc.msgs)
    assert "--unset-all" in pc.commands[0]


# -- when it runs --------------------------------------------------------------------------------------


async def test_a_computer_that_becomes_ready_is_set_up_and_no_other_report_does_it(monkeypatch):
    """api/hosts.py: the host's `running` for a run starts the set-up, after the status is written."""
    hub_ = hosts_mod.HostHub()
    conn = hosts_mod._Conn("h1", uuid.uuid4(), None, 1)
    order, asked = [], []

    async def fake_apply(db, c, msg):
        order.append(("applied", msg.run_id, msg.status))

    class _Db:
        async def __aenter__(self):
            return None

        async def __aexit__(self, *a):
            return False

    def sessions():
        return _Db()

    def soon(s, h, run_id):
        asked.append((s is sessions, h is hub_, run_id))
        order.append(("set up", run_id, None))

    monkeypatch.setattr(hub_, "_apply", fake_apply)
    monkeypatch.setattr(github_mod, "set_up_soon", soon)
    for run_id, status in (("r1", "running"), ("r2", "done"), ("r3", "failed")):
        conn.inbox.put_nowait(RunStatus(run_id=run_id, status=status))
    conn.inbox.put_nowait(None)
    await hub_._work(conn, sessions)
    assert asked == [(True, True, "r1")]
    assert order.index(("applied", "r1", "running")) < order.index(("set up", "r1", None))


async def test_set_up_soon_does_not_wait_and_runs_one_at_a_time_per_computer(monkeypatch):
    run_id, gate, calls = uuid.uuid4(), asyncio.Event(), []

    async def fake(sessions, hub_, rid):
        calls.append(rid)
        await gate.wait()

    monkeypatch.setattr(github_mod, "set_up", fake)
    github_mod.set_up_soon(None, None, str(run_id))  # returns at once: the set-up has not even begun
    assert calls == []
    await asyncio.sleep(0)
    github_mod.set_up_soon(None, None, run_id)  # asked again while the first one works
    github_mod.set_up_soon(None, None, run_id)
    await asyncio.sleep(0)
    assert calls == [run_id]
    gate.set()
    await asyncio.gather(*list(github_mod._TASKS))
    assert calls == [run_id, run_id]  # once more after the first, not twice at once and not three times
    assert not github_mod._busy and not github_mod._again
    github_mod.set_up_soon(None, None, "not-a-run-id")  # a report with a strange id starts nothing
    assert not github_mod._TASKS


async def test_an_error_in_the_set_up_logs_its_kind_and_never_its_words(monkeypatch, caplog):
    async def boom(sessions, hub_, rid):
        raise RuntimeError(f"could not send {LINE}")

    monkeypatch.setattr(github_mod, "set_up", boom)
    with caplog.at_level(logging.DEBUG):
        github_mod.set_up_soon(None, None, uuid.uuid4())
        await asyncio.gather(*list(github_mod._TASKS))
    assert "RuntimeError" in caplog.text and TOKEN not in caplog.text


async def test_saving_or_removing_the_token_sets_running_computers_up_again(client, db, hub, monkeypatch):
    sessions, run_id, team_id = await _team(client, db, token=None)
    other = await _new(client, db)  # a team without repositories
    await _running(db, other["id"])
    asked = []
    monkeypatch.setattr(github_mod, "set_up_soon", lambda s, h, rid: asked.append(rid))
    r = await client.put("/account/github", json={"token": TOKEN}, headers=H)
    assert r.status_code == 200, r.text
    assert asked == [run_id]
    r = await client.delete("/account/github", headers=H)
    assert r.status_code == 200, r.text
    assert asked == [run_id, run_id]


# -- small parts ---------------------------------------------------------------------------------------


def test_scrub_takes_every_secret_out_and_keeps_one_line():
    s = github_mod.scrub
    assert s(f"a {TOKEN} b", TOKEN) == "a *** b"
    assert s(f"a\n {OTHER}\tb") == "a *** b"  # a token's shape, even one that was never saved
    assert s("at https://name:pass@github.com/x and http://tok@host/y") == "at https://***@github.com/x and http://***@host/y"
    assert s("an odd secret here", "odd secret") == "an *** here"
    assert s("nothing to hide", None, "") == "nothing to hide"


def test_git_words_become_plain_reasons():
    w = github_mod.why
    assert w("fatal: write error: No space left on device", True) == "the computer has no room left for it."
    assert w("fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com", True) == (
        "GitHub could not be reached from the computer."
    )
    assert "save a GitHub token on the Account page" in w("remote: Repository not found.", False)
    assert "did not let the saved token read it" in w("fatal: Authentication failed for 'https://github.com/a/b.git/'", True)
    assert w("", True) == "git gave no reason."
    assert w("line one\nfatal: something new\n\n", True) == "git said: fatal: something new"


def test_the_look_at_the_copying_reads_only_its_own_lines():
    b64 = base64.b64encode(b"fatal: no\n").decode()
    out = f"0 ok \n1 failed {b64}\nbash: warning\n2 exists\nx ok \n3 maybe \n4 failed not-base64!\n"
    assert github_mod.parse_poll(out) == [(0, "ok", ""), (1, "failed", "fatal: no\n"), (2, "exists", ""), (4, "failed", "")]
    assert github_mod.parse_poll("") == []


def test_no_command_text_holds_a_place_for_a_secret():
    """The set-up's command lines are built from the repositories, the login and the account number only."""
    cmd = github_mod.start_command(REPOS, "/tmp/scrutifai-repos-abc", login="octo-owner", account=4242, with_token=True)
    assert "token" not in cmd.lower().replace("x-access-token", "")
    assert "x-access-token" not in cmd and "://" not in cmd.replace("https://github.com", "")
    assert "x-access-token" not in github_mod.poll_command("/tmp/x", 2)
    import inspect

    assert "token" not in inspect.signature(github_mod.start_command).parameters
    assert "token" not in inspect.signature(github_mod.poll_command).parameters


# -- the shell text in a real bash, with a made-up git ---------------------------------------------------


def _bash() -> str | None:
    found = shutil.which("bash")
    if found is None or (sys.platform == "win32" and "system32" in found.lower()):
        return None  # none, or Windows' own launcher for another system
    return found


BASH = _bash()
needs_bash = pytest.mark.skipif(BASH is None, reason="no bash on this machine")

FAKE_GIT = """#!/bin/sh
# a made-up git: writes down how it was called, and "copies" by making the folder
printf '%s\\n' "$*" >> "$FAKE_GIT_LOG"
env | grep -c 'x-access-token' >> "$FAKE_GIT_ENV"
if [ "$1" = clone ]; then
  for last; do :; done
  case "$4" in
    *private*) echo "remote: Repository not found." >&2; echo "fatal: repository '$4/' not found" >&2; exit 128;;
  esac
  mkdir -p "$last/.git" && echo made > "$last/README"
fi
exit 0
"""


def _here(tmp_path, text: str) -> str:
    """`text` with the computer's home put under the test's own folder."""
    home = tmp_path.as_posix()
    return text.replace("/home/agent", f"{home}/home").replace("/tmp/scrutifai-repos", f"{home}/tmp/scrutifai-repos")


def _run(tmp_path, command: str, stdin: bytes = b"") -> subprocess.CompletedProcess:
    bin_ = tmp_path / "bin"
    if not bin_.exists():
        bin_.mkdir()
        (bin_ / "git").write_bytes(FAKE_GIT.encode())
        (bin_ / "git").chmod(0o755)
        (tmp_path / "tmp").mkdir()
        (tmp_path / "home").mkdir()
    env = {
        **os.environ, "PATH": f"{bin_}{os.pathsep}{os.environ['PATH']}", "HOME": str(tmp_path / "home"),
        "GIT_CONFIG_GLOBAL": str(tmp_path / "gitconfig"),  # were the real git ever reached, it would write here
        "FAKE_GIT_LOG": (tmp_path / "git.log").as_posix(), "FAKE_GIT_ENV": (tmp_path / "git.env").as_posix(),
    }
    return subprocess.run([BASH, "-c", _here(tmp_path, command)], input=stdin, capture_output=True, env=env, timeout=60)


@needs_bash
def test_in_bash_the_credential_command_writes_its_input_and_says_when_it_got_none(tmp_path):
    got = _run(tmp_path, github_mod.CRED_COMMAND, LINE.encode())
    assert got.returncode == 0 and got.stdout == b"" and got.stderr == b""
    cred = tmp_path / "home" / ".scrutifai" / "github-credentials"
    assert cred.read_bytes() == LINE.encode()
    if sys.platform != "win32":
        assert cred.stat().st_mode & 0o777 == 0o600
        assert (tmp_path / "home" / ".scrutifai").stat().st_mode & 0o077 == 0
    # a second token takes the first one's place, and no half-written file is left
    got = _run(tmp_path, github_mod.CRED_COMMAND, f"https://x-access-token:{OTHER}@github.com\n".encode())
    assert got.returncode == 0 and OTHER in cred.read_text() and TOKEN not in cred.read_text()
    assert sorted(p.name for p in cred.parent.iterdir()) == ["github-credentials"]
    # no input (a host agent from before RunExec.stdin): exit 7, and the file that was there stays
    got = _run(tmp_path, github_mod.CRED_COMMAND, b"")
    assert got.returncode == github_mod.OLD_HOST_EXIT
    assert OTHER in cred.read_text()


def _wait_for(tmp_path, tag: str, count: int) -> list[tuple[int, str, str]]:
    for _ in range(100):
        got = _run(tmp_path, github_mod.poll_command(tag, count))
        assert got.returncode == 0, got.stderr
        ended = github_mod.parse_poll(got.stdout.decode())
        if len(ended) == count:
            return ended
        time.sleep(0.1)
    raise AssertionError("the copying did not end")


@needs_bash
def test_in_bash_the_repositories_are_copied_in_the_background_and_git_never_sees_the_token(tmp_path):
    repos = ["octocat/hello-world", "acme/private-site", "acme/there"]
    tag = "/tmp/scrutifai-repos-test1"
    assert _run(tmp_path, github_mod.CRED_COMMAND, LINE.encode()).returncode == 0
    (tmp_path / "home" / "repos" / "there").mkdir(parents=True)
    (tmp_path / "home" / "repos" / "there" / "mine.txt").write_text("the agent's own work")
    cmd = github_mod.start_command(repos, tag, login="octo-owner", account=4242, with_token=True)
    got = _run(tmp_path, cmd)
    assert got.returncode == 0 and got.stdout == b"" and got.stderr == b""
    ended = _wait_for(tmp_path, tag, 3)
    assert [(n, how) for n, how, _ in ended] == [(0, "ok"), (1, "failed"), (2, "exists")]
    assert "Repository not found" in ended[1][2]
    home = tmp_path / "home"
    assert (home / "repos" / "hello-world" / "README").read_text().strip() == "made"
    assert not (home / "repos" / "private-site").exists()  # a failed copy leaves no folder
    assert list((home / ".scrutifai" / "cloning").iterdir()) == []  # and nothing half-copied
    assert (home / "repos" / "there" / "mine.txt").read_text() == "the agent's own work"  # left alone
    assert sorted(p.name for p in (home / "repos" / "there").iterdir()) == ["mine.txt"]
    calls = (tmp_path / "git.log").read_text().splitlines()
    partial = f"{home.as_posix()}/.scrutifai/cloning"
    assert calls == [
        "config --global --replace-all credential.https://github.com.helper "
        f"store --file={home.as_posix()}/.scrutifai/github-credentials",
        "config --global user.name octo-owner",
        "config --global user.email 4242+octo-owner@users.noreply.github.com",
        f"clone --quiet -- https://github.com/octocat/hello-world.git {partial}/hello-world",
        f"clone --quiet -- https://github.com/acme/private-site.git {partial}/private-site",
    ]
    # the token was in no argument of git and in no environment variable git was given
    assert TOKEN not in (tmp_path / "git.log").read_text()
    assert set((tmp_path / "git.env").read_text().split()) == {"0"}
    # the same again: every folder is there now or fails as before, and nothing is copied twice
    tag2 = "/tmp/scrutifai-repos-test2"
    assert _run(tmp_path, github_mod.start_command(repos, tag2, with_token=False)).returncode == 0
    assert [(n, how) for n, how, _ in _wait_for(tmp_path, tag2, 3)] == [(0, "exists"), (1, "failed"), (2, "exists")]
    # without a token the helper setting and the credential file are taken away
    assert "config --global --unset-all credential.https://github.com.helper" in (tmp_path / "git.log").read_text()
    assert not (home / ".scrutifai" / "github-credentials").exists()


@needs_bash
def test_in_bash_a_repository_name_is_never_run_as_a_command(tmp_path):
    """Names pass `clean_repo` first, so this cannot be reached: the script still treats each one as plain text."""
    tag = "/tmp/scrutifai-repos-test3"
    marker = tmp_path / "ran"
    evil = f"acme/x; touch {marker.as_posix()}"
    cmd = github_mod.start_command([evil], tag, with_token=False).replace(
        github_mod.shlex.quote(evil.split("/")[1]), "x"
    )
    assert _run(tmp_path, cmd).returncode == 0
    _wait_for(tmp_path, tag, 1)
    assert not marker.exists()
