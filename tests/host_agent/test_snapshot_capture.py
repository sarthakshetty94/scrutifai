import shutil
import subprocess
import threading
import time
from pathlib import Path
from socket import socketpair
from types import SimpleNamespace

import pytest

from core.hostproto import OpenFile
from host_agent.docker_runner import DockerRunner
from host_agent.snapshots import (
    EXCLUDES,
    TAR_OK_CODES,
    CopyResult,
    Window,
    match_open_files,
    parse_windows,
    snapshot_cmd,
)

CHROMIUM_NAMES = ["Cookies", "Login Data", "Web Data", "Sessions", "Current Session", "Current Tabs",
                  "Last Session", "Last Tabs"]  # fmt: skip


def test_parse_windows_reads_wmctrl_lpx():
    out = b"0x02200024  0 4242 libreoffice.libreoffice-writer host report.odt - LibreOffice Writer\n"
    assert parse_windows(out) == [Window("0x02200024", 4242, "libreoffice.libreoffice-writer", "report.odt - LibreOffice Writer")]


def test_parse_windows_skips_bad_lines_and_keeps_empty_titles():
    out = (
        b"wmctrl: a warning\n"
        b"0x01  0 notapid x.y host t\n"
        b"0x02  0 77 xfdesktop.Xfdesktop host\n"
        b"0x03 -1 0 N/A host  Desktop\n"
    )
    assert parse_windows(out) == [Window("0x02", 77, "xfdesktop.Xfdesktop", ""), Window("0x03", 0, "N/A", "Desktop")]


def test_match_by_title_basename():
    w = [Window("1", 10, "libreoffice.libreoffice-writer", "report.odt - LibreOffice Writer")]
    assert match_open_files(w, {10: ["soffice.bin"]}, ["output/report.odt"]) == [OpenFile(app="libreoffice-writer", path="output/report.odt", title="report.odt - LibreOffice Writer")]


@pytest.mark.parametrize("arg", ["files/a.FCStd", "/home/agent/files/a.FCStd"])
def test_match_prefers_cmdline_file(arg):
    w = [Window("1", 20, "freecad.FreeCAD", "FreeCAD 0.20.2")]
    files = ["files/a.FCStd", "output/b.FCStd"]
    assert match_open_files(w, {20: ["freecad", arg]}, files) == [OpenFile(app="freecad", path="files/a.FCStd", title="FreeCAD 0.20.2")]


def test_match_ambiguous_title_skipped():
    w = [Window("1", 10, "libreoffice.libreoffice-writer", "report.odt - LibreOffice Writer")]
    assert match_open_files(w, {10: ["soffice.bin"]}, ["output/report.odt", "files/report.odt"]) == []


def test_match_title_needs_the_whole_name():
    """F4: a.txt is not the file in a window titled data.txt."""
    w = [Window("1", 10, "openstudioapp.OpenStudioApp", "data.txt - Mousepad")]
    assert match_open_files(w, {}, ["output/a.txt"]) == []
    assert match_open_files(w, {}, ["output/a.txt", "output/data.txt"]) == [
        OpenFile(app="openstudio", path="output/data.txt", title="data.txt - Mousepad")
    ]


@pytest.mark.parametrize(
    "title",
    ["a.txt", "a.txt - Editor", "a.txt* Editor", "[a.txt] Editor", "Editor (a.txt)", "Editor - ~/output/a.txt", "*a.txt"],
)
def test_match_title_name_as_a_token(title):
    w = [Window("1", 10, "openstudioapp.OpenStudioApp", title)]
    assert [f.path for f in match_open_files(w, {}, ["output/a.txt"])] == ["output/a.txt"]


@pytest.mark.parametrize("title", ["data.txt - Editor", "a.txt.bak - Editor", "a.txtx", "my-a.txt - Editor", "a.txt2"])
def test_match_title_name_inside_a_longer_name(title):
    w = [Window("1", 10, "openstudioapp.OpenStudioApp", title)]
    assert match_open_files(w, {}, ["output/a.txt"]) == []


def test_match_skips_windows_without_app_or_file_and_drops_duplicates():
    w = [
        Window("1", 5, "xfce4-terminal.Xfce4-terminal", "Terminal - agent@desk: ~/output"),  # no app
        Window("2", 10, "libreoffice.libreoffice-writer", "Untitled 1 - LibreOffice Writer"),  # app, no file
        Window("3", 30, "libreoffice.libreoffice-calc", "sheet.ods - LibreOffice Calc"),
        Window("4", 30, "libreoffice.libreoffice-calc", "sheet.ods - LibreOffice Calc"),
    ]
    files = ["output/sheet.ods", "output/notes.txt"]
    assert match_open_files(w, {}, files) == [OpenFile(app="libreoffice-calc", path="output/sheet.ods", title="sheet.ods - LibreOffice Calc")]


def test_match_uses_class_when_title_names_no_app():
    w = [Window("1", 40, "openstudioapp.OpenStudioApp", "model.osm*")]
    assert match_open_files(w, {}, ["output/model.osm"]) == [OpenFile(app="openstudio", path="output/model.osm", title="model.osm*")]


def test_excludes_drop_chromium_logins():
    cmd = snapshot_cmd()
    assert cmd[:5] == ["tar", "-c", "--format=posix", "-C", "/home/agent"]
    assert cmd[-1] == "."
    assert cmd[5:-1] == [f"--exclude={p}" for p in EXCLUDES]
    text = " ".join(cmd)
    for name in CHROMIUM_NAMES:
        assert f"./.config/chromium/*/{name}" in text
    assert "--exclude=./.cache/chromium" in cmd


def test_excludes_drop_host_bound_locks_and_opencode_modules():
    cmd = snapshot_cmd()
    for pattern in ["./.config/chromium/Singleton*", "./.config/libreoffice/*/.lock", ".~lock.*#",
                    "./.config/opencode/node_modules"]:  # fmt: skip
        assert f"--exclude={pattern}" in cmd


def _gnu_tar() -> str | None:
    tar = shutil.which("tar")
    if tar is None:
        return None
    try:
        version = subprocess.run([tar, "--version"], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    return tar if "GNU tar" in version else None


@pytest.mark.skipif(_gnu_tar() is None, reason="needs GNU tar, as in the desktop image")
def test_excludes_work_in_gnu_tar(tmp_path: Path):
    home = tmp_path / "home"
    keep = ["output/r.odt", ".config/chromium/Default/Preferences", ".config/chromium/Default/Bookmarks",
            ".local/share/opencode/opencode.db", ".config/opencode/opencode.json",
            ".config/opencode/package.json", ".config/libreoffice/4/user/registrymodifications.xcu",
            "output/notes.lock"]  # fmt: skip
    drop = ["Cookies", "Cookies-journal", "Login Data", "Login Data-journal", "Web Data", "Sessions/Session_1",
            "Current Session", "Current Tabs", "Last Session", "Last Tabs"]  # fmt: skip
    dropped = [f".config/chromium/Default/{n}" for n in drop] + [
        ".config/chromium/Default/Network/Cookies",
        ".config/chromium/Profile 1/Login Data",
        ".cache/chromium/Default/Cache/data_0",
        ".config/chromium/SingletonLock",
        ".config/chromium/SingletonCookie",
        ".config/chromium/SingletonSocket",
        ".config/libreoffice/4/.lock",
        "output/.~lock.r.odt#",
        "files/sub dir/.~lock.sheet.ods#",
        ".config/opencode/node_modules/yaml/package.json",
    ]
    for rel in keep + dropped:
        (home / rel).parent.mkdir(parents=True, exist_ok=True)
        (home / rel).write_bytes(b"x")
    cmd = snapshot_cmd()
    cmd[0], cmd[4] = _gnu_tar(), home.as_posix()
    archive = subprocess.run(cmd, capture_output=True, check=True, timeout=30).stdout
    names = subprocess.run([_gnu_tar(), "-t"], input=archive, capture_output=True, check=True, timeout=30).stdout
    listed = {n.removeprefix("./").rstrip("/") for n in names.decode().splitlines()}
    assert set(keep) <= listed
    assert listed.isdisjoint(dropped)
    assert listed.isdisjoint({".config/chromium/Default/Sessions", ".cache/chromium", ".config/opencode/node_modules"})


class _FakeApi:
    """The low-level Docker API calls exec_to_file makes, with frames as `exec_start(demux=True)` yields them."""

    def __init__(self, frames, code=0, delay=0.0, end_delay=0.0):
        self.frames, self.code, self.delay, self.end_delay = frames, code, delay, end_delay
        self.cmd = None

    def exec_create(self, cid, cmd, **kw):
        self.cmd = cmd
        self.user = kw.get("user")
        return {"Id": "e1"}

    def exec_start(self, exec_id, stream, demux):
        for frame in self.frames:
            time.sleep(self.delay)
            yield frame
        time.sleep(self.end_delay)  # the stream stays open with nothing on it, until `timeout` kills the command

    def exec_inspect(self, exec_id):
        return {"ExitCode": self.code}


def _runner(api):
    return DockerRunner(client=SimpleNamespace(api=api))


C = SimpleNamespace(id="c1", name="run-r1")


def test_exec_to_file_streams_stdout_under_timeout(tmp_path):
    api = _FakeApi([(b"ab", None), (None, b"tar: a warning"), (b"cd", None)])
    dest = tmp_path / "r1.tar"
    assert _runner(api).exec_to_file(C, ["tar", "-c", "."], dest, 60) == CopyResult.OK
    assert dest.read_bytes() == b"abcd"
    assert api.cmd == ["timeout", "-s", "KILL", "60", "tar", "-c", "."]
    assert api.user == ""  # the container's own user


def test_exec_to_file_runs_as_the_named_user(tmp_path):
    """The screen recording is streamed out as the recorder's user: the agent's user cannot read /rec."""
    api = _FakeApi([(b"mp4", None)])
    dest = tmp_path / "r1.video.part"
    assert _runner(api).exec_to_file(C, ["cat"], dest, 60, user="1001:1001") == CopyResult.OK
    assert api.user == "1001:1001" and dest.read_bytes() == b"mp4"


@pytest.mark.parametrize(
    ("code", "ok_codes", "result"),
    [
        (1, TAR_OK_CODES, CopyResult.OK),  # tar: a file changed while it was read, the archive is complete
        (2, TAR_OK_CODES, CopyResult.FAILED),
        (137, TAR_OK_CODES, CopyResult.FAILED),  # killed before the deadline (e.g. out of memory)
    ],
)
def test_exec_to_file_exit_codes(tmp_path, code, ok_codes, result):
    dest = tmp_path / "r1.tar"
    runner = _runner(_FakeApi([(b"ab", None)], code=code))
    assert runner.exec_to_file(C, ["tar"], dest, 60, ok_codes=ok_codes) == result
    assert dest.exists() == (result == CopyResult.OK)


def test_exec_to_file_default_accepts_only_zero(tmp_path):
    dest = tmp_path / "r1.tar"
    assert _runner(_FakeApi([(b"ab", None)], code=1)).exec_to_file(C, ["tar"], dest, 60) == CopyResult.FAILED
    assert not dest.exists()


def test_exec_to_file_deadline_deletes_the_file(tmp_path):
    dest = tmp_path / "r1.tar"
    api = _FakeApi([(b"ab", None)] * 10, delay=0.05)
    assert _runner(api).exec_to_file(C, ["tar"], dest, 0.1, ok_codes=TAR_OK_CODES) == CopyResult.TIMEOUT
    assert not dest.exists()
    assert api.cmd[:4] == ["timeout", "-s", "KILL", "1"]


def test_exec_to_file_killed_at_the_deadline_is_a_timeout(tmp_path):
    dest = tmp_path / "r1.tar"
    api = _FakeApi([(b"ab", None)], code=137, end_delay=0.15)
    assert _runner(api).exec_to_file(C, ["tar"], dest, 0.1, ok_codes=TAR_OK_CODES) == CopyResult.TIMEOUT
    assert not dest.exists()


def test_exec_to_file_docker_error_deletes_the_file(tmp_path):
    class Broken(_FakeApi):
        def exec_start(self, exec_id, stream, demux):
            yield b"ab", None
            raise ConnectionError("socket closed")

    dest = tmp_path / "r1.tar"
    with pytest.raises(ConnectionError):
        _runner(Broken([])).exec_to_file(C, ["tar"], dest, 60)
    assert not dest.exists()


class _StdinApi:
    """exec_create/exec_start(socket=True)/exec_inspect for exec_stdin. `kind` picks what exec_start returns:
    "socketio" (Linux: a SocketIO over the socket, as `_sock`) or "npipe" (Windows: no half-close)."""

    def __init__(self, kind: str, code=0):
        self.kind, self.code = kind, code
        self.created: dict = {}
        self.received = b""
        self.inspects = 0

    def exec_create(self, cid, cmd, **kw):
        self.created = {"cmd": cmd, **kw}
        return {"Id": "e1"}

    def exec_start(self, exec_id, socket):
        assert socket is True
        if self.kind == "npipe":
            return _FakePipe(self)
        ours, theirs = socketpair()

        def daemon():  # reads stdin to EOF, writes a stream frame, then closes, as the exec ending does
            while data := theirs.recv(4096):
                self.received += data
            theirs.sendall(b"\x02\x00\x00\x00\x00\x00\x00\x05warn\n")
            theirs.close()

        threading.Thread(target=daemon, daemon=True).start()
        return ours.makefile("rwb", buffering=0)  # a SocketIO, whose `_sock` is the socket

    def exec_inspect(self, exec_id):
        self.inspects += 1
        if self.inspects == 1:
            return {"Running": True, "ExitCode": None}
        return {"Running": False, "ExitCode": self.code}


class _FakePipe:
    """NpipeSocket: sendall and close, and `shutdown` closes the whole pipe."""

    def __init__(self, api):
        self.api = api
        self.closed = False

    def sendall(self, data):
        assert not self.closed
        self.api.received += data

    def shutdown(self, how):
        self.close()

    def recv(self, n):
        raise AssertionError("a closed pipe cannot be read")

    def close(self):
        self.closed = True


@pytest.mark.parametrize("kind", ["socketio", "npipe"])
@pytest.mark.parametrize("code", [0, 2])
def test_exec_stdin_writes_closes_and_returns_the_exit_code(kind, code):
    api = _StdinApi(kind, code=code)
    assert _runner(api).exec_stdin(C, ["tar", "-x", "-C", "/home/agent"], iter([b"ab", b"", b"cd"])) == code
    assert api.received == b"abcd"
    assert api.created["cmd"] == ["tar", "-x", "-C", "/home/agent"]
    assert api.created["stdin"] is True


def test_exec_stdin_closes_the_socket_when_the_chunks_fail():
    api = _StdinApi("npipe")
    pipe = None
    real = api.exec_start

    def start(exec_id, socket):
        nonlocal pipe
        pipe = real(exec_id, socket)
        return pipe

    api.exec_start = start

    def chunks():
        yield b"ab"
        raise ConnectionError("download dropped")

    with pytest.raises(ConnectionError):
        _runner(api).exec_stdin(C, ["tar", "-x"], chunks())
    assert pipe.closed
