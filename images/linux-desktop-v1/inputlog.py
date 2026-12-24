#!/usr/bin/env python3
"""Record the user's clicks and keys while they control the desktop.

    inputlog.py start   start recording in the background (a fresh /tmp/input.jsonl)
    inputlog.py stop    stop recording and flush the last record

One JSON object per line in /tmp/input.jsonl:
    {"t": 1730000000.1, "type": "click", "x": 10, "y": 20, "button": "left", "window": "Untitled - Mousepad"}
    {"t": 1730000001.2, "type": "text", "text": "hello", "window": "..."}
    {"t": 1730000002.3, "type": "key", "key": "ctrl+s", "window": "..."}
Consecutive printable keys in one window merge into one text record.

Events come from the X RECORD extension, so they are seen whichever window has focus. It runs as the
desktop user and needs no root.
"""
import json
import os
import signal
import subprocess
import sys
import time

LOG = "/tmp/input.jsonl"
PID = "/tmp/inputlog.pid"
BUTTONS = {1: "left", 2: "middle", 3: "right", 4: "scroll_up", 5: "scroll_down", 6: "scroll_left",
           7: "scroll_right", 8: "back", 9: "forward"}
MODIFIER_KEYS = {"Shift_L", "Shift_R", "Control_L", "Control_R", "Alt_L", "Alt_R", "Meta_L", "Meta_R",
                 "Super_L", "Super_R", "ISO_Level3_Shift", "Caps_Lock", "Num_Lock", "Mode_switch"}
# X modifier state bits: Shift, Lock, Control, Mod1 (alt), Mod4 (super)
SHIFT, LOCK, CONTROL, MOD1, MOD4 = 1, 2, 4, 8, 64


class Recorder:
    def __init__(self, out, display, query):
        from Xlib import XK
        self.XK = XK
        self.names = {}  # keysym -> name, e.g. 0xff0d -> "Return"
        for attr in dir(XK):
            if attr.startswith("XK_"):
                self.names.setdefault(getattr(XK, attr), attr[3:])
        self.out = out
        self.display = display  # for keycode lookups
        self.query = query      # a separate connection for window queries
        self.text = None        # pending merged text record
        self.held = set()       # modifier keys held down (RECORD device events may carry no state)

    # window titles

    def _name(self, win):
        try:
            for atom in ("_NET_WM_NAME", "WM_NAME"):
                prop = win.get_full_property(self.query.intern_atom(atom), 0)
                if prop and prop.value:
                    v = prop.value
                    return v.decode("utf-8", "replace") if isinstance(v, bytes) else str(v)
        except Exception:
            pass
        return None

    def _client_under(self, win, depth=0):
        """The first window below `win` that has a title (window managers wrap clients in frames)."""
        name = self._name(win)
        if name or depth > 4:
            return name
        try:
            children = win.query_tree().children
        except Exception:
            return None
        for child in reversed(children):
            name = self._client_under(child, depth + 1)
            if name:
                return name
        return None

    def window_at_pointer(self):
        try:
            child = self.query.screen().root.query_pointer().child
            if child:
                return self._client_under(child) or ""
        except Exception:
            pass
        return self.active_window()

    def active_window(self):
        try:
            root = self.query.screen().root
            prop = root.get_full_property(self.query.intern_atom("_NET_ACTIVE_WINDOW"), 0)
            if prop and prop.value and prop.value[0]:
                return self._name(self.query.create_resource_object("window", prop.value[0])) or ""
        except Exception:
            pass
        return ""

    # records

    def write(self, rec):
        self.out.write(json.dumps(rec) + "\n")
        self.out.flush()

    def flush_text(self):
        if self.text:
            self.write(self.text)
            self.text = None

    def click(self, x, y, button):
        self.flush_text()
        if (x, y) == (0, 0):  # device events may carry no position
            try:
                p = self.query.screen().root.query_pointer()
                x, y = p.root_x, p.root_y
            except Exception:
                pass
        self.write({"t": time.time(), "type": "click", "x": x, "y": y,
                    "button": BUTTONS.get(button, str(button)), "window": self.window_at_pointer()})

    def _held_state(self):
        state = 0
        for names, bit in ((("Shift_L", "Shift_R"), SHIFT), (("Control_L", "Control_R"), CONTROL),
                           (("Alt_L", "Alt_R", "Meta_L", "Meta_R"), MOD1), (("Super_L", "Super_R"), MOD4)):
            if self.held.intersection(names):
                state |= bit
        return state

    def key_release(self, keycode):
        self.held.discard(self.names.get(self.display.keycode_to_keysym(keycode, 0), ""))

    def key(self, keycode, state):
        unshifted = self.display.keycode_to_keysym(keycode, 0)
        base = self.names.get(unshifted) or f"keycode_{keycode}"
        if base in MODIFIER_KEYS:
            self.held.add(base)
            return
        state |= self._held_state()
        shifted = bool(state & SHIFT) != bool(state & LOCK)
        sym = (self.display.keycode_to_keysym(keycode, 1) if shifted else 0) or unshifted
        char = _printable(sym)
        if char is not None and not state & (CONTROL | MOD1 | MOD4):
            window = self.active_window()
            if self.text and self.text["window"] == window:
                self.text["text"] += char
            else:
                self.flush_text()
                self.text = {"t": time.time(), "type": "text", "text": char, "window": window}
            return
        self.flush_text()
        mods = [m for bit, m in ((CONTROL, "ctrl"), (MOD1, "alt"), (MOD4, "super"), (SHIFT, "shift"))
                if state & bit]
        self.write({"t": time.time(), "type": "key", "key": "+".join(mods + [base]),
                    "window": self.active_window()})


def _printable(sym):
    """The character a keysym types, or None for function, navigation and control keys."""
    if 0x20 <= sym <= 0x7E or 0xA0 <= sym <= 0xFF:
        return chr(sym)
    if 0x01000100 <= sym <= 0x0110FFFF:  # Unicode keysyms
        return chr(sym - 0x01000000)
    return None


def run():
    from Xlib import X, display
    from Xlib.ext import record
    from Xlib.protocol import rq

    data = display.Display()   # carries the RECORD context
    query = display.Display()  # keycode lookups and window queries (the data connection is busy)
    if not data.has_extension("RECORD"):
        print("inputlog: the X server has no RECORD extension", file=sys.stderr)
        return 1
    out = open(LOG, "a", encoding="utf-8")
    rec = Recorder(out, query, query)
    ctx = data.record_create_context(0, [record.AllClients], [{
        "core_requests": (0, 0), "core_replies": (0, 0), "ext_requests": (0, 0, 0, 0),
        "ext_replies": (0, 0, 0, 0), "delivered_events": (0, 0), "device_events": (X.KeyPress, X.ButtonPress),
        "errors": (0, 0), "client_started": False, "client_died": False}])

    def stop(*_):
        rec.flush_text()
        out.close()
        os._exit(0)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    def handle(reply):
        if reply.category != record.FromServer or reply.client_swapped or not len(reply.data):
            return
        buf = reply.data
        while len(buf):
            event, buf = rq.EventField(None).parse_binary_value(buf, data.display, None, None)
            if event.type == X.ButtonPress:
                rec.click(event.root_x, event.root_y, event.detail)
            elif event.type == X.KeyPress:
                rec.key(event.detail, event.state)
            elif event.type == X.KeyRelease:
                rec.key_release(event.detail)

    data.record_enable_context(ctx, handle)  # blocks until the context is disabled
    stop()
    return 0


def _alive(pid):
    try:
        with open(f"/proc/{pid}/stat") as f:
            return f.read().rsplit(")", 1)[1].split()[0] != "Z"  # an unreaped zombie has stopped
    except (OSError, IndexError):
        return False


def _read_pid():
    try:
        with open(PID) as f:
            return int(f.read().strip())
    except (OSError, ValueError):
        return None


def start():
    pid = _read_pid()
    if pid and _alive(pid):
        return 0  # already recording
    open(LOG, "w").close()
    proc = subprocess.Popen([sys.executable, os.path.abspath(__file__), "run"], stdin=subprocess.DEVNULL,
                            stdout=subprocess.DEVNULL, stderr=open("/tmp/inputlog.log", "a"),
                            start_new_session=True)
    with open(PID, "w") as f:
        f.write(str(proc.pid))
    time.sleep(0.5)  # let it open its RECORD context before the caller sends input
    if proc.poll() is not None:
        print("inputlog: recorder exited, see /tmp/inputlog.log", file=sys.stderr)
        return 1
    return 0


def stop():
    pid = _read_pid()
    if pid and _alive(pid):
        os.kill(pid, signal.SIGTERM)
        for _ in range(50):
            if not _alive(pid):
                break
            time.sleep(0.1)
    try:
        os.remove(PID)
    except OSError:
        pass
    return 0


def main(argv):
    cmd = argv[1] if len(argv) > 1 else ""
    if cmd == "start":
        return start()
    if cmd == "stop":
        return stop()
    if cmd == "run":
        return run()
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
