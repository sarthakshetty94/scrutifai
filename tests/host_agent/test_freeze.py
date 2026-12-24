import contextlib
import importlib.util
import io
import json
import os
import signal
from pathlib import Path


_spec = importlib.util.spec_from_file_location(
    "freeze", Path(__file__).resolve().parents[2] / "images" / "linux-desktop-v1" / "freeze.py")
freeze = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(freeze)

Proc = freeze.Proc
ME = 999


def table(*rows):
    return {r[0]: Proc(r[0], r[1], r[2], r[3] if len(r) > 3 else "100", r[4] if len(r) > 4 else "") for r in rows}


def tokens(procs, *pids):
    return {freeze.token(procs[p]) for p in pids}


def freeze_once(monkeypatch, gone):
    """One freeze of pids 50 and 51 in final mode. SIGSTOP finds the pids in `gone` already exited."""
    procs = table((1, 0, "init"), (50, 1, "sleep"), (51, 1, "sleep"))
    stopped = []

    def kill(pid, sig):
        assert sig == 19
        if pid in gone:
            raise ProcessLookupError(pid)
        stopped.append(pid)

    def state_of(pid):
        assert pid not in gone, "the settle wait must skip a process that was not signalled"
        return "T"

    monkeypatch.setattr(freeze, "snapshot", lambda: procs)
    monkeypatch.setattr(freeze, "last_pid", lambda: "7")
    monkeypatch.setattr(freeze, "state_of", state_of)
    monkeypatch.setattr(os, "kill", kill)
    monkeypatch.setattr(signal, "SIGSTOP", 19, raising=False)  # Windows has no SIGSTOP
    frozen = []
    freeze.freeze("final", set(), freeze.time.monotonic() + 5, frozen)
    return frozen, stopped


def test_process_that_already_exited_is_not_recorded_and_not_retried(monkeypatch):
    frozen, stopped = freeze_once(monkeypatch, gone={50})
    assert frozen == ["51:100"]
    assert stopped == [51]


def test_signalled_process_is_recorded(monkeypatch):
    frozen, _ = freeze_once(monkeypatch, gone=set())
    assert frozen == ["50:100", "51:100"]


def test_thaw_skips_a_token_whose_process_is_gone(monkeypatch):
    procs = table((1, 0, "init"), (51, 1, "sleep", "200"))
    sent = []
    monkeypatch.setattr(freeze, "snapshot", lambda: procs)
    monkeypatch.setattr(os, "kill", lambda pid, sig: sent.append(pid), raising=False)
    monkeypatch.setattr(signal, "SIGCONT", 18, raising=False)
    freeze.thaw(["50:100", "51:100", "51:200"])
    assert sent == [51]


def test_unreadable_pid_counter_logs_once_and_the_tokens_stay_the_last_line(monkeypatch, tmp_path):
    monkeypatch.setattr(freeze, "NS_LAST_PID", str(tmp_path / "missing"))
    monkeypatch.setattr(freeze, "counter_warned", False)
    monkeypatch.setattr(freeze, "snapshot", lambda: table((1, 0, "init")))
    both = io.StringIO()  # exec_wait returns stdout and stderr as one stream
    with contextlib.redirect_stdout(both), contextlib.redirect_stderr(both):
        assert freeze.main(["freeze.py", "final", "", "5"]) == 0
        assert freeze.last_pid() == ""
    log, tokens = both.getvalue().splitlines()  # one line of log, however often the counter was read
    assert "cannot read" in log
    assert json.loads(tokens) == []  # the supervisor parses the last line


def test_takeover_freezes_new_process_outside_baseline():
    procs = table((1, 0, "init"), (10, 1, "xfwm4"), (50, 1, "sleep"), (ME, 1, "python3"))
    assert freeze.takeover_targets(procs, tokens(procs, 1, 10), set(), ME) == {50}


def test_takeover_keeps_windowed_program_and_children():
    procs = table((1, 0, "init"), (20, 1, "firefox"), (21, 20, "Web Content"), (22, 21, "helper"), (50, 1, "sleep"))
    assert freeze.takeover_targets(procs, tokens(procs, 1), {20}, ME) == {50}


def test_takeover_freezes_shell_and_commands_in_terminal_but_not_the_terminal():
    procs = table((1, 0, "init"), (30, 1, "xfce4-terminal"), (31, 30, "bash"), (32, 31, "python3"))
    assert freeze.takeover_targets(procs, tokens(procs, 1), {30}, ME) == {31, 32}


def test_takeover_freezes_terminal_child_of_windowed_program():
    procs = table((1, 0, "init"), (20, 1, "mousepad"), (30, 20, "xfce4-terminal"), (31, 30, "bash"))
    assert freeze.takeover_targets(procs, tokens(procs, 1), {20, 30}, ME) == {31}


def test_takeover_keeps_dbus_activated_helper():
    procs = table((1, 0, "init"), (6, 1, "xfconfd", "100", "/usr/lib/x86_64-linux-gnu/xfce4/xfconf/xfconfd"),
                  (7, 1, "dconf-service", "100", "/usr/libexec/dconf-service"), (50, 1, "sleep"))
    assert freeze.takeover_targets(procs, tokens(procs, 1), set(), ME) == {50}


def test_takeover_freezes_a_renamed_process_with_another_exe():
    procs = table((1, 0, "init"), (6, 1, "xfconfd", "100", "/usr/bin/python3"))
    assert freeze.takeover_targets(procs, tokens(procs, 1), set(), ME) == {6}


def test_takeover_keeps_helper_alone_not_its_children():
    procs = table((1, 0, "init"), (6, 1, "dconf-service", "100", "/usr/libexec/dconf-service"), (50, 6, "sleep"))
    assert freeze.takeover_targets(procs, tokens(procs, 1), set(), ME) == {50}


def test_parse_stat_survives_non_utf8_comm():
    raw = b"123 (\xff\xfeevil) S 7 123 123 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 1 0 5555 0 0 0"
    comm, ppid, start, state = freeze.parse_stat(raw)
    assert (ppid, start, state) == (7, "5555", "S") and "evil" in comm


def test_parse_stat_comm_with_parentheses():
    raw = b"9 (a) b) R 1 9 9 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 42 0 0 0"
    assert freeze.parse_stat(raw) == ("a) b", 1, "42", "R")


def test_final_keeps_only_desktop_programs_from_baseline():
    procs = table((1, 0, "init"), (10, 1, "Xvfb"), (11, 1, "xfwm4"), (12, 1, "x11vnc"),
                  (14, 1, "firefox"), (50, 1, "sleep"), (ME, 1, "python3"))
    assert freeze.final_targets(procs, tokens(procs, 1, 10, 11, 12, 14), ME) == {14, 50}


def test_final_freezes_a_renamed_process_outside_baseline():
    procs = table((1, 0, "init"), (10, 1, "Xvfb"), (60, 1, "xfwm4"))
    assert freeze.final_targets(procs, tokens(procs, 1, 10), ME) == {60}


def test_reused_pid_is_not_baseline():
    procs = table((1, 0, "init"), (50, 1, "sleep", "200"))
    baseline = {"1:100", "50:100"}
    assert freeze.takeover_targets(procs, baseline, set(), ME) == {50}
