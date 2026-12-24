#!/usr/bin/env python3
"""Freeze and thaw the processes in the desktop with SIGSTOP and SIGCONT.

    freeze.py baseline                    print the running processes as JSON ["pid:starttime", ...]
    freeze.py takeover <baseline> <secs>  freeze what started after the baseline, except programs with a window
    freeze.py final <baseline> <secs>     freeze everything except the desktop programs of the baseline
    freeze.py thaw <frozen>               SIGCONT the frozen processes, children first

<baseline> and <frozen> are comma-joined tokens. A token is "pid:starttime", where starttime is field 22 of
/proc/pid/stat, so a reused pid never matches. takeover and final print the frozen tokens, parents first.
They exit 1 by themselves after <secs> (printing what they froze so far), so no freeze loop outlives the
caller's limit. baseline first waits up to 20 s for the xfce programs to be running.
"""
import json
import os
import sys
import time
from collections import namedtuple

Proc = namedtuple("Proc", "pid ppid comm start exe", defaults=("",))

TERMINALS = {"xfce4-terminal"}
DESKTOP_PROGRAMS = {"Xvfb", "xfwm4", "x11vnc"}
DISPLAY = ":1"
NS_LAST_PID = "/proc/sys/kernel/ns_last_pid"
BASELINE_WAIT = 20
BASELINE_PROGRAMS = {"xfwm4", "xfdesktop", "xfce4-panel"}
# Desktop helpers that apps block on. They run with ppid 1, so they are matched by /proc/pid/exe, which a
# process cannot change by renaming itself. Only paths that exist in the image.
HELPER_EXES = {
    "/usr/bin/dbus-daemon",
    "/usr/bin/xfce4-session",
    "/usr/bin/xfwm4",
    "/usr/bin/xfce4-panel",
    "/usr/bin/xfdesktop",
    "/usr/bin/xfsettingsd",
    "/usr/lib/x86_64-linux-gnu/xfce4/xfconf/xfconfd",
    "/usr/lib/x86_64-linux-gnu/xfce4/panel/wrapper-2.0",
    "/usr/libexec/dconf-service",
}


counter_warned = False


class Deadline(Exception):
    pass


def token(p):
    return f"{p.pid}:{p.start}"


def descendants(procs, roots):
    kids = {}
    for p in procs.values():
        kids.setdefault(p.ppid, []).append(p.pid)
    seen = set()
    stack = list(roots)
    while stack:
        for c in kids.get(stack.pop(), []):
            if c not in seen:
                seen.add(c)
                stack.append(c)
    return seen


def takeover_targets(procs, baseline, windows, me):
    candidates = {pid for pid, p in procs.items() if pid != me and token(p) not in baseline}
    terminal_windows = {pid for pid in windows if pid in procs and procs[pid].comm in TERMINALS}
    app_windows = {pid for pid in windows if pid in procs} - terminal_windows
    helpers = {pid for pid, p in procs.items() if p.exe in HELPER_EXES}
    keep = app_windows | descendants(procs, app_windows) | helpers
    keep -= descendants(procs, terminal_windows)
    keep |= terminal_windows
    return candidates - keep


def final_targets(procs, baseline, me):
    return {pid for pid, p in procs.items()
            if pid != me and pid != 1 and not (token(p) in baseline and p.comm in DESKTOP_PROGRAMS)}


def parse_stat(raw):
    """(comm, ppid, start, state) from the bytes of /proc/pid/stat. comm can hold any bytes."""
    head, _, rest = raw.rpartition(b")")
    comm = head.partition(b"(")[2].decode("utf-8", errors="replace")
    fields = rest.split()
    return comm, int(fields[1]), fields[19].decode(), fields[0].decode()


def real_uid(name):
    """The real uid from /proc/<pid>/status. The /proc/<pid> folder owner is root for a non-dumpable
    process, so it cannot be used."""
    with open(f"/proc/{name}/status", "rb") as f:
        for line in f:
            if line.startswith(b"Uid:"):
                return int(line.split()[1])
    raise ValueError("no Uid line")


def snapshot():
    """Every process this user may signal. The recorder is another user, so os.kill on it would raise
    PermissionError, and it must keep running."""
    procs = {}
    me = os.getuid()
    for name in os.listdir("/proc"):
        if not name.isdigit():
            continue
        try:
            if real_uid(name) != me:
                continue
        except (OSError, ValueError, IndexError):
            continue
        try:
            with open(f"/proc/{name}/stat", "rb") as f:
                comm, ppid, start, _ = parse_stat(f.read())
        except (OSError, ValueError, IndexError):
            continue
        try:
            exe = os.readlink(f"/proc/{name}/exe")
        except OSError:
            exe = ""
        procs[int(name)] = Proc(int(name), ppid, comm, start, exe)
    return procs


def state_of(pid):
    try:
        with open(f"/proc/{pid}/stat", "rb") as f:
            return parse_stat(f.read())[3]
    except (OSError, ValueError, IndexError):
        return None


def last_pid():
    global counter_warned
    try:
        with open(NS_LAST_PID) as f:
            return f.read().strip()
    except OSError:
        if not counter_warned:
            counter_warned = True  # stderr comes before the JSON line, which is the last line the supervisor reads
            print(f"freeze: cannot read {NS_LAST_PID}, not checking for new pids", file=sys.stderr)
        return ""


def window_pids():
    from Xlib import X, display
    from Xlib.error import XError
    d = display.Display(DISPLAY)
    try:
        root = d.screen().root
        clients = root.get_full_property(d.intern_atom("_NET_CLIENT_LIST"), X.AnyPropertyType)
        pid_atom = d.intern_atom("_NET_WM_PID")
        pids = set()
        for wid in (clients.value if clients else []):
            try:
                prop = d.create_resource_object("window", wid).get_full_property(pid_atom, X.AnyPropertyType)
            except XError:
                continue  # the window closed during the scan
            if prop and len(prop.value):
                pids.add(int(prop.value[0]))
        return pids
    finally:
        d.close()


def depth(procs, pid):
    n = 0
    while pid in procs and n < 1000:
        pid = procs[pid].ppid
        n += 1
    return n


def freeze(mode, baseline, deadline, frozen):
    """Freeze until a pass finds nothing new and no pid was allocated during it. Appends to frozen."""
    import signal
    me = os.getpid()
    done = set()
    while True:
        if time.monotonic() > deadline:
            raise Deadline()
        pids_before = last_pid()
        procs = snapshot()
        if mode == "takeover":
            targets = takeover_targets(procs, baseline, window_pids(), me)
        else:
            targets = final_targets(procs, baseline, me)
        new = sorted((pid for pid in targets if token(procs[pid]) not in done),
                     key=lambda pid: (depth(procs, pid), pid))
        if not new:
            if last_pid() == pids_before:
                return
            continue
        signalled = []
        for pid in new:
            done.add(token(procs[pid]))
            try:
                os.kill(pid, signal.SIGSTOP)
            except ProcessLookupError:
                continue  # it has exited, so there is nothing to thaw
            frozen.append(token(procs[pid]))
            signalled.append(pid)
        for pid in signalled:
            # A zombie cannot be stopped, so Z counts as settled.
            while state_of(pid) not in (None, "T", "t", "Z", "X"):
                if time.monotonic() > deadline:
                    raise Deadline()
                time.sleep(0.01)


def wait_for_desktop():
    end = time.monotonic() + BASELINE_WAIT
    while time.monotonic() < end:
        if BASELINE_PROGRAMS <= {p.comm for p in snapshot().values()}:
            return
        time.sleep(0.25)


def thaw(tokens):
    import signal
    procs = snapshot()
    for tok in reversed(tokens):
        pid, _, start = tok.partition(":")
        p = procs.get(int(pid))
        if p is not None and p.start == start:
            try:
                os.kill(p.pid, signal.SIGCONT)
            except OSError:
                pass


def split(arg):
    return [t for t in arg.split(",") if t]


def main(argv):
    cmd = argv[1] if len(argv) > 1 else ""
    if cmd not in ("baseline", "takeover", "final", "thaw") or (cmd in ("takeover", "final") and len(argv) < 4):
        print(__doc__, file=sys.stderr)
        return 2
    arg = argv[2] if len(argv) > 2 else ""
    if cmd == "baseline":
        wait_for_desktop()
        out = [token(p) for p in snapshot().values()]
    elif cmd == "thaw":
        thaw(split(arg))
        out = []
    else:
        out = []
        try:
            freeze(cmd, set(split(arg)), time.monotonic() + float(argv[3]), out)
        except Deadline:
            print(json.dumps(out))
            print("freeze: deadline reached", file=sys.stderr)
            return 1
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
