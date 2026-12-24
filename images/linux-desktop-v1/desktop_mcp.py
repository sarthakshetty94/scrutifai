#!/usr/bin/env python3
"""Minimal MCP server (stdio, JSON-RPC 2.0) that lets Claude Code see and control this container's desktop.

Every action tool returns a fresh screenshot so the agent sees the result without an extra call. `batch` runs
several actions and returns one screenshot. `elements` reads the front window's controls from the accessibility
tree (AT-SPI) as text, with no screenshot.

Two kinds of image carry this file. The full image (images/linux-desktop-v1) has every program, and the texts below
name some of them. A computer built from the base image and app packs (images/base, images/packs) has only the
programs its owner chose: there the texts name no program that may be missing, and the `apps` tool lists what is
installed, read from /etc/scrutifai/base.json and /etc/scrutifai/packs.json. The server reads TOOLS from this file
too (api/routes/mcp.py), outside any image: see modular().
"""
import base64
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time

W, H = 1280, 800

KEY_ALIASES = {
    "enter": "Return", "return": "Return", "esc": "Escape", "escape": "Escape",
    "backspace": "BackSpace", "del": "Delete", "delete": "Delete", "tab": "Tab",
    "space": "space", "pageup": "Page_Up", "page_up": "Page_Up", "pagedown": "Page_Down",
    "page_down": "Page_Down", "home": "Home", "end": "End", "up": "Up", "down": "Down",
    "left": "Left", "right": "Right", "control": "ctrl", "ctrl": "ctrl", "cmd": "super",
    "command": "super", "win": "super", "meta": "super", "super": "super", "alt": "alt",
    "shift": "shift", "insert": "Insert",
}
BUTTONS = {"left": 1, "middle": 2, "right": 3}
SCROLL = {"up": 4, "down": 5, "left": 6, "right": 7}

XY = {"x": {"type": "integer", "description": f"0-{W - 1}, screenshot pixels"},
      "y": {"type": "integer", "description": f"0-{H - 1}, screenshot pixels"}}
MODS = {"modifiers": {"type": "string", "description": "Optional held keys, e.g. 'ctrl' or 'ctrl+shift'"}}
PASTE_MIN = 40  # characters in one run of text (between newlines and tabs) that are pasted instead of typed
BATCH_MAX = 30
STEP_ACTIONS = ["click", "move", "drag", "scroll", "type", "key", "wait"]
# Roles listed by `elements` without a query: the controls an agent clicks or types into.
CONTROL_ROLES = {
    "push button", "toggle button", "check box", "radio button", "menu item", "check menu item", "radio menu item",
    "menu", "combo box", "text", "entry", "password text", "spin button", "slider", "page tab", "list item",
    "tree item", "link", "icon", "tool bar", "table column header", "split button", "toggle switch",
}
# Containers whose children are not walked: a spreadsheet's table alone has billions of cells.
BIG_CHILD_COUNT = 400
# opencode gives an MCP call 60 s (BASE_CONFIG "timeout": 60000), so every wait ends well before that.
WAIT_MAX = 50
SETTLE = 1.5  # open_app: seconds the window list must stay the same before the app counts as open
SPLASH = re.compile(r"\b(startup|splash|loading)\b", re.IGNORECASE)  # titles of start screens, not the app window
HOME = "/home/agent"
# Window classes of the desktop itself, never an app's window.
DESKTOP_CLASSES = ("xfdesktop", "xfce4-panel", "xfwm4", "wrapper-2.0")
# Program names whose processes are not the one named (LibreOffice runs as soffice.bin under oosplash).
PROCESS_ALIASES = {"soffice": ("soffice.bin", "oosplash", "soffice"), "libreoffice": ("soffice.bin", "oosplash", "soffice")}
CHECKFILE = "/opt/desk/checkfile.py"
# What a computer built from the base image and app packs has. SCRUTIFAI_ETC moves the folder for tests.
ETC = os.environ.get("SCRUTIFAI_ETC") or "/etc/scrutifai"
BASE_FILE = os.path.join(ETC, "base.json")  # the base image's version and its own programs
PACKS_FILE = os.path.join(ETC, "packs.json")  # the installed packs with their programs, written by the local build
KNOWLEDGE = "/knowledge"
ADD_HINT = "The owner can add programs to their computers from their own PC with: scrutifai apps add <name>"


def modular():
    """Whether the texts are for a computer built from the base image and app packs.

    Yes in such a computer (it has base.json). No in the full image, which has /opt/desk and no base.json. Outside any
    image the server is reading the tool list: yes, unless it is the hosted service (SCRUTIFAI_ADDON=hosted), whose
    computers are the full image."""
    if os.path.exists(BASE_FILE):
        return True
    if os.path.isdir("/opt/desk"):
        return False
    addon = os.environ.get("SCRUTIFAI_ADDON")
    if addon is None:
        try:  # the server may take the setting from its .env file
            from core.settings import settings
            addon = settings.addon
        except Exception:  # not on the server
            addon = None
    return addon != "hosted"


MODULAR = modular()

TOOLS = [
    {"name": "screenshot", "description": f"Capture the whole {W}x{H} screen.",
     "inputSchema": {"type": "object", "properties": {}}},
    {"name": "click", "description": "Click at a point. clicks=2 double-clicks, 3 triple-clicks.",
     "inputSchema": {"type": "object", "required": ["x", "y"], "properties": {
         **XY, "button": {"type": "string", "enum": ["left", "right", "middle"]},
         "clicks": {"type": "integer", "minimum": 1, "maximum": 3}, **MODS}}},
    {"name": "move", "description": "Move the mouse without clicking (hover).",
     "inputSchema": {"type": "object", "required": ["x", "y"], "properties": XY}},
    {"name": "drag", "description": "Press the left button at (from_x, from_y), drag to (to_x, to_y), release.",
     "inputSchema": {"type": "object", "required": ["from_x", "from_y", "to_x", "to_y"], "properties": {
         "from_x": {"type": "integer"}, "from_y": {"type": "integer"},
         "to_x": {"type": "integer"}, "to_y": {"type": "integer"}, **MODS}}},
    {"name": "scroll", "description": "Scroll the mouse wheel at a point.",
     "inputSchema": {"type": "object", "required": ["x", "y", "direction"], "properties": {
         **XY, "direction": {"type": "string", "enum": ["up", "down", "left", "right"]},
         "amount": {"type": "integer", "minimum": 1, "maximum": 30, "description": "Wheel clicks, default 5"}}}},
    {"name": "type", "description": "Type text at the keyboard focus. A newline presses Enter and a tab presses Tab. "
     f"A run of {PASTE_MIN} or more characters is pasted through the clipboard, which is much faster. "
     "Set paste=false where pasting does not work, so every key is typed.",
     "inputSchema": {"type": "object", "required": ["text"], "properties": {
         "text": {"type": "string"}, "paste": {"type": "boolean", "description": "Default true"}}}},
    {"name": "key", "description": "Press a key or combination, e.g. 'Return', 'ctrl+s', 'alt+Tab'.",
     "inputSchema": {"type": "object", "required": ["keys"], "properties": {
         "keys": {"type": "string"}, "repeat": {"type": "integer", "minimum": 1, "maximum": 50}}}},
    {"name": "zoom", "description": "Capture a region at higher detail to read small text.",
     "inputSchema": {"type": "object", "required": ["x0", "y0", "x1", "y1"], "properties": {
         "x0": {"type": "integer"}, "y0": {"type": "integer"}, "x1": {"type": "integer"}, "y1": {"type": "integer"}}}},
    {"name": "batch", "description": "Run several actions in a row and get one screenshot at the end. Use it whenever "
     "you already know the next few actions, for example click a field, type, press Tab, type, press Return. "
     f"Each step is an object with \"action\" ({', '.join(STEP_ACTIONS)}) and that tool's arguments, for example "
     "{\"action\": \"click\", \"x\": 40, \"y\": 90} or {\"action\": \"key\", \"keys\": \"ctrl+s\"}. "
     f"Up to {BATCH_MAX} steps. The batch stops at the first step that fails and says which.",
     "inputSchema": {"type": "object", "required": ["steps"], "properties": {"steps": {
         "type": "array", "minItems": 1, "maxItems": BATCH_MAX, "items": {
             "type": "object", "required": ["action"],
             "properties": {"action": {"type": "string", "enum": STEP_ACTIONS}}, "additionalProperties": True}}}}},
    {"name": "elements", "description": "List the controls in the front window as text, with the point to click for "
     "each: buttons, menus, tabs, fields, list items. No screenshot, so it is quick and cheap. Use it to find a "
     "control by name instead of searching a screenshot. `query` keeps every element whose name contains it, "
     "including labels. Some apps show little or nothing: Blender, Java apps such as JOSM, and web page content.",
     "inputSchema": {"type": "object", "properties": {
         "query": {"type": "string", "description": "Optional text to match in element names, case-insensitive"},
         "all_windows": {"type": "boolean", "description": "List every open window, not just the front one"}}}},
    {"name": "wait", "description": "Wait for something to load, then screenshot.",
     "inputSchema": {"type": "object", "properties": {"seconds": {"type": "number", "maximum": 30}}}},
    {"name": "open_app", "description": "Start a desktop application and wait until its window is on screen, then "
     "screenshot. Use this instead of starting GUI apps from Bash (a background app started from Bash can hold the "
     "Bash call open for 2 minutes). Example command: 'libreoffice --calc /home/agent/output/book.ods', 'librecad', "
     "'freecad /home/agent/files/part.FCStd'. LibreOffice opens files in a new window of the running LibreOffice.",
     "inputSchema": {"type": "object", "required": ["command"], "properties": {
         "command": {"type": "string", "description": "The program and its arguments, as typed in a terminal (no &, no pipes)"},
         "window": {"type": "string", "description": "Optional text or regex in the window title to wait for. "
                    "Default: any new window"},
         "seconds": {"type": "number", "maximum": WAIT_MAX, "description": f"Most to wait, default 40, at most {WAIT_MAX}"}}}},
    {"name": "close_app", "description": "Close a program cleanly and wait until it is gone, then screenshot. `app` "
     "matches window titles first (e.g. 'LibreOffice Calc', 'drainage.ods') and then program names (e.g. soffice, "
     "librecad, sweethome3d). Closing LibreOffice also removes its .~lock files. force=true kills without asking "
     "to save. Use this instead of pkill -f, which can kill the Bash call itself.",
     "inputSchema": {"type": "object", "required": ["app"], "properties": {
         "app": {"type": "string"}, "force": {"type": "boolean", "description": "Default false"}}}},
    {"name": "wait_for", "description": "Wait until something happens instead of sleeping a guessed time, then "
     "report it (with a screenshot for windows). Give one of: `window` (a window whose title or class matches "
     "appears), `gone` (no window or program matching it is left), `file` (the file exists and has stopped growing, "
     "e.g. an export).",
     "inputSchema": {"type": "object", "properties": {
         "window": {"type": "string"}, "gone": {"type": "string"}, "file": {"type": "string"},
         "seconds": {"type": "number", "maximum": WAIT_MAX, "description": f"Most to wait, default 30, at most {WAIT_MAX}"}}}},
    {"name": "check_file", "description": "Read back a file you made, to check it in one call: spreadsheets "
     "(.ods .xlsx .xls .csv) show every sheet's cells with computed values and formulas and list error cells, "
     "documents and slides (.docx .odt .pptx .odp) their text, headings and tables, PDFs their page count and "
     "text (page=N returns that page as an image), DXF drawings their layers, entities, texts and dimensions, "
     "images the image, folders their files. Use it instead of unzipping files or writing check scripts.",
     "inputSchema": {"type": "object", "required": ["path"], "properties": {
         "path": {"type": "string"}, "sheet": {"type": "string", "description": "Only this sheet"},
         "rows": {"type": "integer", "minimum": 1, "maximum": 500, "description": "Rows per sheet, default 40"},
         "page": {"type": "integer", "minimum": 1, "description": "PDF only: show this page as an image"}}}},
    {"name": "finish", "description": "Call once when the user's task is complete and every deliverable is saved, "
     "then write your final summary. The session ends about a minute after you stop. Never call it when you are "
     "asking the user a question or waiting for their answer.",
     "inputSchema": {"type": "object", "properties": {}}},
]

# A computer built from the base image and app packs: no text names a program that may be missing, and `apps` lists
# what is there. The texts above stay as they are for the full image.
APPS_TOOL = {
    "name": "apps", "description": "List the programs on this computer, with the command that starts each. Computers "
    "differ: each has only the programs its owner chose. Call it before you plan work that needs a program, and tell "
    "the owner when the one you need is missing.",
    "inputSchema": {"type": "object", "properties": {}}}
MODULAR_TEXTS = {
    "elements": "List the controls in the front window as text, with the point to click for "
    "each: buttons, menus, tabs, fields, list items. No screenshot, so it is quick and cheap. Use it to find a "
    "control by name instead of searching a screenshot. `query` keeps every element whose name contains it, "
    "including labels. Some apps show little or nothing: 3D programs that draw their own windows, Java apps, and web "
    "page content.",
    "open_app": "Start a desktop application and wait until its window is on screen, then "
    "screenshot. Use this instead of starting GUI apps from Bash (a background app started from Bash can hold the "
    "Bash call open for 2 minutes). Example command: 'libreoffice --calc /home/agent/output/book.ods'. Which other "
    "programs there are depends on the computer: `apps` lists them with their commands. LibreOffice opens files in "
    "a new window of the running LibreOffice.",
    "close_app": "Close a program cleanly and wait until it is gone, then screenshot. `app` "
    "matches window titles first (e.g. 'LibreOffice Calc', 'drainage.ods') and then program names (e.g. soffice, "
    "chromium). Closing LibreOffice also removes its .~lock files. force=true kills without asking "
    "to save. Use this instead of pkill -f, which can kill the Bash call itself.",
}
if MODULAR:
    for _tool in TOOLS:
        if _tool["name"] in MODULAR_TEXTS:
            _tool["description"] = MODULAR_TEXTS[_tool["name"]]
    TOOLS.insert(next(i for i, t in enumerate(TOOLS) if t["name"] == "open_app"), APPS_TOOL)


class ToolError(Exception):
    pass


def _read_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _clean_apps(apps):
    """The entries of an `apps` list that have a name and a command, as plain strings."""
    out = []
    for a in apps if isinstance(apps, list) else []:
        if isinstance(a, dict) and isinstance(a.get("name"), str) and isinstance(a.get("command"), str):
            out.append({k: str(v) for k, v in a.items() if k in ("name", "command", "about", "window", "check")})
    return out


def installed():
    """What this computer has: [(source, version, apps)], the base first, then each pack in packs.json. A source is
    "base" or a pack's name. Files that are missing or unreadable count as nothing installed."""
    out = []
    base = _read_json(BASE_FILE)
    if base:
        out.append(("base", str(base.get("version") or ""), _clean_apps(base.get("apps"))))
    packs = (_read_json(PACKS_FILE) or {}).get("packs")
    for p in packs if isinstance(packs, list) else []:
        if isinstance(p, dict) and isinstance(p.get("id"), str):
            out.append((str(p.get("name") or p["id"]), str(p.get("version") or ""), _clean_apps(p.get("apps"))))
    return out


def apps_text():
    """The `apps` tool's answer: every program of the base and of the installed packs, one line each."""
    found = installed()
    if not found:
        return ("This computer carries no list of its programs. Try the program's command with open_app, or look in "
                "/usr/share/applications.")
    lines = ["Programs on this computer. Start one that has a window with open_app and its command. Every command "
             "also works in a terminal."]
    for source, version, apps in found:
        if source != "base":
            lines.append(f"{source}{' ' + version if version else ''}:")
        for a in apps:
            about = f", {a['about']}" if a.get("about") else ""
            kind = "" if a.get("window") else " [command line, no window]"
            lines.append(f"- {a['name']}{about}: `{a['command']}`{kind}")
    if os.path.isdir(KNOWLEDGE):
        notes = sorted(d for d in os.listdir(KNOWLEDGE) if os.path.isdir(os.path.join(KNOWLEDGE, d)))
        if notes:
            lines.append(f"Notes on using some of them are in {KNOWLEDGE}/<name>/ ({', '.join(notes)}): read a "
                         "program's notes before you use it.")
    lines.append("A program that is not in this list is not installed. " + ADD_HINT)
    return "\n".join(lines)


def not_installed(program):
    """What open_app says when the program is not on a computer built from packs."""
    names = [a["name"] for _, _, apps in installed() for a in apps if a.get("window")]
    return (f"{program} is not on this computer. Programs with a window here: {', '.join(names) or 'none listed'}. "
            f"Call apps for their commands. {ADD_HINT}")


def xdotool(*args):
    r = subprocess.run(["xdotool", *map(str, args)], capture_output=True, text=True, timeout=30)
    if r.returncode != 0:
        raise ToolError(r.stderr.strip() or f"xdotool exited {r.returncode}")
    return r.stdout


def combo(text):
    return "+".join(KEY_ALIASES.get(p.strip().lower(), p.strip()) for p in str(text).split("+") if p.strip())


def mods(text):
    return [KEY_ALIASES.get(p.strip().lower(), p.strip()) for p in str(text or "").split("+") if p.strip()]


def point(x, y):
    x, y = int(x), int(y)
    if not (0 <= x < W and 0 <= y < H):
        raise ToolError(f"({x}, {y}) is outside the {W}x{H} screen")
    return x, y


def with_mods(modifiers, action):
    out = []
    for m in mods(modifiers):
        out += ["keydown", m]
    out += action
    for m in reversed(mods(modifiers)):
        out += ["keyup", m]
    return out


def capture(region=None):
    cmd = ["import", "-silent", "-window", "root"]
    if region:
        x0, y0, x1, y1 = region
        cmd += ["-crop", f"{x1 - x0}x{y1 - y0}+{x0}+{y0}", "+repage", "-resize", f"{W}x{H}"]
    r = subprocess.run(cmd + ["-quality", "85", "jpg:-"], capture_output=True, timeout=20)
    if r.returncode != 0 or not r.stdout:
        raise ToolError("screenshot failed: " + r.stderr.decode(errors="replace")[:200])
    return {"type": "image", "data": base64.b64encode(r.stdout).decode(), "mimeType": "image/jpeg"}


def paste(text):
    """Put `text` on the clipboard and paste it into the focused window (Ctrl+Shift+V in a terminal)."""
    # xclip stays in the background to serve the clipboard, so its output must not be a pipe we wait on.
    subprocess.run(["xclip", "-selection", "clipboard", "-i"], input=text.encode(), stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, timeout=10, check=True)
    r = subprocess.run(["xdotool", "getactivewindow", "getwindowclassname"], capture_output=True, text=True, timeout=10)
    terminal = any(t in r.stdout.lower() for t in ("terminal", "xterm", "konsole"))
    time.sleep(0.05)
    xdotool("key", "--clearmodifiers", "ctrl+shift+v" if terminal else "ctrl+v")
    time.sleep(0.15)  # the app reads the clipboard after the key press


def type_text(text, use_paste=True):
    # xdotool does not deliver newlines and tabs reliably, so press Return/Tab for them.
    for part in re.split(r"(\n|\t)", str(text)):
        if part == "\n":
            xdotool("key", "Return")
        elif part == "\t":
            xdotool("key", "Tab")
        elif use_paste and len(part) >= PASTE_MIN:
            paste(part)
        else:
            for i in range(0, len(part), 200):
                xdotool("type", "--delay", 8, "--", part[i:i + 200])


def act(name, a):
    """Do one screen action. No screenshot."""
    if name == "click":
        x, y = point(a["x"], a["y"])
        clicks = max(1, min(int(a.get("clicks") or 1), 3))
        xdotool("mousemove", "--sync", x, y,
                *with_mods(a.get("modifiers"), ["click", "--repeat", clicks, "--delay", 90, BUTTONS.get(a.get("button") or "left", 1)]))
    elif name == "move":
        xdotool("mousemove", "--sync", *point(a["x"], a["y"]))
    elif name == "drag":
        sx, sy = point(a["from_x"], a["from_y"])
        ex, ey = point(a["to_x"], a["to_y"])
        xdotool("mousemove", "--sync", sx, sy, *with_mods(a.get("modifiers"), [
            "mousedown", 1, "sleep", 0.15, "mousemove", "--sync", ex, ey, "sleep", 0.15, "mouseup", 1]))
    elif name == "scroll":
        x, y = point(a["x"], a["y"])
        if a.get("direction") not in SCROLL:
            raise ToolError("direction must be up, down, left or right")
        xdotool("mousemove", "--sync", x, y, "click", "--repeat", max(1, min(int(a.get("amount") or 5), 30)),
                "--delay", 40, SCROLL[a["direction"]])
    elif name == "type":
        type_text(a.get("text", ""), a.get("paste") is not False)
    elif name == "key":
        xdotool("key", "--repeat", max(1, min(int(a.get("repeat") or 1), 50)), "--delay", 60, "--", combo(a["keys"]))
    elif name == "wait":
        time.sleep(max(0.0, min(float(a.get("seconds") or 2), 30)))
    else:
        raise ToolError(f"unknown action {name}")


def batch(steps):
    if not isinstance(steps, list) or not steps:
        raise ToolError("steps must be a non-empty list")
    if len(steps) > BATCH_MAX:
        raise ToolError(f"at most {BATCH_MAX} steps")
    for i, step in enumerate(steps, 1):
        action = step.get("action") if isinstance(step, dict) else None
        if action not in STEP_ACTIONS:
            return f"Step {i} has no valid action (one of {', '.join(STEP_ACTIONS)}). Steps from {i} on did not run."
        try:
            act(action, step)
        except (ToolError, KeyError, ValueError, TypeError, subprocess.SubprocessError) as e:
            return f"Step {i} ({action}) failed: {e}. Steps 1-{i - 1} ran, steps from {i} on did not."
        time.sleep(0.25)  # let the app handle one step before the next
    return f"Ran all {len(steps)} steps."


def elements(query=None, all_windows=False, limit=150, max_nodes=6000, max_seconds=8.0):
    """The front window's controls (or every window's) from the accessibility tree, one line each."""
    try:
        import pyatspi
    except ImportError:
        raise ToolError("the accessibility library is not installed")
    q = (query or "").strip().lower()
    wins = []
    for app in pyatspi.Registry.getDesktop(0):
        if app is None or app.name in ("xfwm4", "xfdesktop", "xfce4-panel"):
            continue  # the desktop's own frames, wallpaper and panel
        for win in app:
            try:
                state = win.getState()
                if not state.contains(pyatspi.STATE_SHOWING):
                    continue
                wins.append((state.contains(pyatspi.STATE_ACTIVE), app.name, win))
            except Exception:
                continue
    if not all_windows and any(active for active, _, _ in wins):
        wins = [w for w in wins if w[0]]
    if not wins:
        return "No window exposes its controls. Use a screenshot instead."
    lines, visited, start, cut = [], 0, time.time(), ""
    for _, app_name, win in wins:
        lines.append(f"Window \"{win.name}\" ({app_name})")
        stack = [(win, 1)]
        while stack:
            node, depth = stack.pop()
            visited += 1
            if visited > max_nodes or time.time() - start > max_seconds:
                cut = " The list was cut short: the window has too many elements. Use query to narrow it."
                stack = []
                break
            try:
                state = node.getState()
                if node is not win and not state.contains(pyatspi.STATE_SHOWING):
                    continue
                role, name = node.getRoleName(), (node.name or "").strip()
                count = node.childCount
            except Exception:
                continue
            wanted = (q in name.lower() or q in role) if q else (role in CONTROL_ROLES and (name or role in (
                "text", "entry", "combo box", "spin button")))
            if wanted and node is not win and len(lines) < limit:
                try:
                    x, y, w, h = node.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
                except Exception:
                    x = y = w = h = -1
                if w > 0 and h > 0 and 0 <= x + w // 2 < W and 0 <= y + h // 2 < H:
                    flags = [s for s, st in (("focused", pyatspi.STATE_FOCUSED), ("checked", pyatspi.STATE_CHECKED),
                                             ("selected", pyatspi.STATE_SELECTED), ("disabled", None))
                             if (st is not None and state.contains(st))
                             or (st is None and not state.contains(pyatspi.STATE_ENABLED))]
                    label = f"\"{name[:80]}\"" if name else "(no name)"
                    lines.append(f"{'  ' * min(depth, 6)}{role} {label} click ({x + w // 2}, {y + h // 2})"
                                 + (f" [{', '.join(flags)}]" if flags else ""))
            if role == "combo box" and not state.contains(pyatspi.STATE_EXPANDED):
                continue  # a closed dropdown's items count as showing in Qt, though they are not on screen
            if count > BIG_CHILD_COUNT:
                if role in ("table", "tree table", "tree", "list", "document spreadsheet"):
                    continue  # too many children to walk (a sheet's cells); click by position instead
            for i in range(min(count, BIG_CHILD_COUNT) - 1, -1, -1):
                try:
                    child = node.getChildAtIndex(i)
                except Exception:
                    continue
                if child is not None:
                    stack.append((child, depth + 1))
    if len(lines) >= limit:
        cut += f" Only the first {limit} lines are shown. Use query to narrow it."
    if len(lines) == len(wins):
        lines.append("  (no matching controls)" if q else "  (this window exposes no controls; use a screenshot)")
    return "\n".join(lines) + ("\n" + cut.strip() if cut else "")


def windows():
    """Visible app windows as (id, pid, class, title), from the window manager's list."""
    r = subprocess.run(["wmctrl", "-lpx"], capture_output=True, text=True, timeout=10)
    out = []
    for line in r.stdout.splitlines():
        parts = line.split(None, 5)
        if len(parts) < 5:
            continue
        wid, pid, wclass = parts[0], parts[2], parts[3]
        title = parts[5] if len(parts) > 5 else ""
        if any(d in wclass.lower() for d in DESKTOP_CLASSES):
            continue
        out.append((wid, int(pid) if pid.isdigit() else 0, wclass, title))
    return out


def matcher(text):
    try:
        rx = re.compile(text, re.IGNORECASE)
    except re.error:
        rx = re.compile(re.escape(text), re.IGNORECASE)
    return lambda s: bool(rx.search(s or ""))


def matching_windows(text):
    m = matcher(text)
    return [w for w in windows() if m(w[3]) or m(w[2])]


def _own_tree():
    """This server and every process above it (opencode), which must never be closed."""
    mine, p = set(), os.getpid()
    while p > 1:
        mine.add(p)
        try:
            with open(f"/proc/{p}/stat") as f:
                p = int(f.read().rsplit(")", 1)[1].split()[1])
        except (OSError, ValueError, IndexError):
            break
    return mine


def processes(name):
    """PIDs whose program is `name`: argv[0]'s file name, or a .jar or .py argument's (java and python apps)."""
    want = name.lower()
    names = {n.lower() for n in PROCESS_ALIASES.get(want, (name,))}
    mine = _own_tree()
    pids = []
    for d in os.listdir("/proc"):
        if not d.isdigit() or int(d) in mine:
            continue
        try:
            with open(f"/proc/{d}/cmdline", "rb") as f:
                argv = [x.decode(errors="replace") for x in f.read().split(b"\0") if x]
        except OSError:
            continue
        if not argv:
            continue
        prog = os.path.basename(argv[0]).lower()
        extra = [os.path.basename(x).lower() for x in argv[1:] if x.endswith((".jar", ".py"))]
        if prog in names or prog.startswith(want + ".") or any(want in x for x in extra):
            pids.append(int(d))
    return pids


def alive(pid):
    try:
        with open(f"/proc/{pid}/stat") as f:
            return f.read().rsplit(")", 1)[1].split()[0] != "Z"
    except OSError:
        return False


def open_app(a):
    command = str(a.get("command") or "").strip()
    if not command or re.search(r"[;&|<>`]|\$\(", command):
        raise ToolError("command must be one program with its arguments, with no ; & | < > or $( )")
    try:
        argv = shlex.split(command)
    except ValueError as e:
        raise ToolError(f"could not read the command: {e}")
    if MODULAR and not shutil.which(argv[0]) and not os.path.exists(argv[0]):
        raise ToolError(not_installed(argv[0]))
    seconds = max(1.0, min(float(a.get("seconds") or 40), WAIT_MAX))
    before = {w[0] for w in windows()}
    want = matcher(a["window"]) if a.get("window") else None
    name = re.sub(r"\W+", "-", os.path.basename(argv[0]))[:40]
    logpath = f"/tmp/app-{name}.log"
    with open(logpath, "ab") as logf:
        try:
            proc = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=logf, stderr=subprocess.STDOUT,
                                    cwd=HOME, start_new_session=True, close_fds=True)
        except OSError as e:
            raise ToolError(f"could not start {argv[0]}: {e}")
    start = time.time()
    while time.time() - start < seconds:
        now = windows()
        hit = [w for w in now if want(w[3]) or want(w[2])] if want else [w for w in now if w[0] not in before]
        hit = [w for w in hit if not SPLASH.search(w[3])]  # GIMP's "GIMP Startup" and the like are not the app yet
        if hit:
            # A splash screen comes first in some apps (LibreOffice's "LibreOffice"), so wait until the window
            # list stops changing for SETTLE seconds, within the time left.
            seen, since = None, time.time()
            while time.time() - start < seconds:
                now = tuple((w[0], w[3]) for w in windows())
                if now != seen:
                    seen, since = now, time.time()
                elif time.time() - since >= SETTLE:
                    break
                time.sleep(0.3)
            titles = [w[3] for w in windows() if w[0] not in before] or [hit[0][3]]
            return [{"type": "text", "text": f"Window \"{titles[-1]}\" is open after {time.time() - start:.0f} s."},
                    capture()]
        code = proc.poll()
        if code not in (None, 0):
            break  # it failed (a hand-off to a running LibreOffice exits 0)
        time.sleep(0.4)
    try:
        with open(logpath, "rb") as f:
            tail = f.read()[-600:].decode(errors="replace").strip()
    except OSError:
        tail = ""
    code = proc.poll()
    state = "is still starting" if code is None else f"exited with code {code}"
    return [{"type": "text", "text": f"No new window after {time.time() - start:.0f} s; {argv[0]} {state}."
             + (f" Its output ({logpath}):\n{tail}" if tail else "") + " Wait with wait_for, or look at the screen."},
            capture()]


def remove_lo_locks():
    removed = []
    for root, depth in ((f"{HOME}/output", 4), (f"{HOME}/files", 4), (f"{HOME}/scripts", 4), (HOME, 0)):
        for dirpath, dirs, files in os.walk(root):
            if dirpath[len(root):].count("/") >= depth:
                dirs[:] = []
            for f in files:
                if f.startswith(".~lock.") and f.endswith("#"):
                    try:
                        os.remove(os.path.join(dirpath, f))
                        removed.append(f)
                    except OSError:
                        pass
    return sorted(set(removed))


def _cmdline(pid):
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            return f.read().decode(errors="replace")
    except OSError:
        return ""


def close_app(a):
    app = str(a.get("app") or "").strip()
    if not app:
        raise ToolError("app is required")
    force = bool(a.get("force"))
    wins = matching_windows(app)
    mine = _own_tree()
    pids = ({w[1] for w in wins if w[1]} or set(processes(app))) - mine
    if not wins and not pids:
        return [{"type": "text", "text": f"Nothing matching \"{app}\" is open."}]
    lo = app.lower() in PROCESS_ALIASES or any("soffice" in _cmdline(p) for p in pids)
    if lo:
        pids |= set(processes("soffice"))
    if not force and wins:
        for w in wins:
            subprocess.run(["wmctrl", "-ic", w[0]], capture_output=True, timeout=10)
        end = time.time() + 6
        while time.time() < end and matching_windows(app):
            time.sleep(0.3)
        if matching_windows(app):
            return [{"type": "text", "text": "The window is still open, probably asking whether to save. Answer it, or "
                     "call close_app again with force=true to close without saving."}, capture()]
        if lo:  # LibreOffice keeps running for its other windows; leave them unless none is left
            if any("libreoffice" in w[2].lower() or "soffice" in w[2].lower() for w in windows()):
                locks = remove_lo_locks()
                return [{"type": "text", "text": f"Closed \"{app}\". Other LibreOffice windows are still open."
                         + (f" Removed lock files: {', '.join(locks)}." if locks else "")}, capture()]
    for sig in (15, 9):
        for p in pids:
            try:
                os.kill(p, sig)
            except OSError:
                pass
        end = time.time() + (5 if sig == 15 else 3)
        while time.time() < end and any(alive(p) for p in pids):
            time.sleep(0.2)
        if not any(alive(p) for p in pids):
            break
    left = [p for p in pids if alive(p)]
    locks = remove_lo_locks() if lo else []
    text = (f"Closed \"{app}\"." if not left else f"Processes {left} are still running.") + (
        f" Removed lock files: {', '.join(locks)}." if locks else "")
    time.sleep(0.5)
    return [{"type": "text", "text": text}, capture()]


def wait_for(a):
    seconds = max(0.5, min(float(a.get("seconds") or 30), WAIT_MAX))
    start = time.time()
    if a.get("window"):
        what = f"window \"{a['window']}\""
        done = lambda: bool(matching_windows(a["window"]))  # noqa: E731
    elif a.get("gone"):
        g = a["gone"]
        what = f"\"{g}\" to close"
        done = lambda: not matching_windows(g) and not processes(g)  # noqa: E731
    elif a.get("file"):
        path = os.path.expanduser(a["file"])
        last = {"size": -1, "since": time.time()}

        def done():
            try:
                size = os.path.getsize(path)
            except OSError:
                return False
            if size != last["size"]:
                last.update(size=size, since=time.time())
                return False
            return size > 0 and time.time() - last["since"] >= 1.0
        what = f"file {path}"
    else:
        raise ToolError("give window, gone or file")
    while not done():
        if time.time() - start > seconds:
            return [{"type": "text", "text": f"Still waiting for {what} after {seconds:.0f} s."}, capture()]
        time.sleep(0.3)
    text = f"Done after {time.time() - start:.1f} s: {what}" + (" is there." if a.get("window") else ".")
    if a.get("file"):
        return [{"type": "text", "text": text + f" Size {os.path.getsize(path)} bytes."}]
    time.sleep(0.5)
    return [{"type": "text", "text": text}, capture()]


IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".tif", ".tiff", ".svg")


def jpeg_part(data):
    return {"type": "image", "data": base64.b64encode(data).decode(), "mimeType": "image/jpeg"}


def check_file(a):
    path = os.path.expanduser(str(a.get("path") or ""))
    if not path:
        raise ToolError("path is required")
    ext = os.path.splitext(path)[1].lower()
    if ext in IMAGE_EXTS and os.path.isfile(path):
        r = subprocess.run(["convert", path + "[0]", "-resize", f"{W}x{H}>", "-quality", "85", "jpg:-"],
                           capture_output=True, timeout=30)
        if r.returncode != 0 or not r.stdout:
            raise ToolError("could not read the image: " + r.stderr.decode(errors="replace")[:200])
        ident = subprocess.run(["identify", "-format", "%wx%h", path + "[0]"], capture_output=True, text=True, timeout=10)
        return [{"type": "text", "text": f"{path}: image {ident.stdout.strip()}, {os.path.getsize(path)} bytes"},
                jpeg_part(r.stdout)]
    if ext == ".pdf" and a.get("page") and os.path.isfile(path):
        p = int(a["page"])
        r = subprocess.run(["pdftoppm", "-f", str(p), "-l", str(p), "-r", "80", "-jpeg", "-singlefile", path],
                           capture_output=True, timeout=30)
        if r.returncode != 0 or not r.stdout:
            raise ToolError(f"could not draw page {p}: " + r.stderr.decode(errors="replace")[:200])
        img = subprocess.run(["convert", "-", "-resize", f"{W}x{H}>", "-quality", "85", "jpg:-"], input=r.stdout,
                             capture_output=True, timeout=30).stdout or r.stdout
        return [{"type": "text", "text": f"{path}, page {p}:"}, jpeg_part(img)]
    cmd = ["python3", CHECKFILE, path, "--rows", str(int(a.get("rows") or 40))]
    if a.get("sheet"):
        cmd += ["--sheet", str(a["sheet"])]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=45)
    except subprocess.TimeoutExpired:
        raise ToolError("reading the file took over 45 s")
    text = r.stdout.strip() or ("could not read the file: " + r.stderr.strip()[-600:])
    return [{"type": "text", "text": text}]


def call(name, a):
    if name == "screenshot":
        return [capture()]
    if name == "apps":
        return [{"type": "text", "text": apps_text()}]
    if name == "open_app":
        return open_app(a)
    if name == "close_app":
        return close_app(a)
    if name == "wait_for":
        return wait_for(a)
    if name == "check_file":
        return check_file(a)
    if name == "finish":  # the platform sees this call in the run's events and ends the session
        return [{"type": "text", "text": "Recorded. Now write your final summary for the user."}]
    if name == "zoom":
        x0, y0 = point(a["x0"], a["y0"])
        x1, y1 = min(int(a["x1"]), W), min(int(a["y1"]), H)
        if x1 <= x0 or y1 <= y0:
            raise ToolError("empty region")
        return [{"type": "text", "text": f"Zoomed view of ({x0},{y0})-({x1},{y1}). Click coordinates still use the full screen."},
                capture((x0, y0, x1, y1))]
    if name == "elements":
        try:
            text = elements(a.get("query"), bool(a.get("all_windows")))
        except ToolError:
            raise
        except Exception as e:  # the accessibility bus raises its own error types
            raise ToolError(f"could not read the window's controls ({e}). Use a screenshot instead.")
        return [{"type": "text", "text": text}]
    if name == "batch":
        note = batch(a.get("steps"))
        time.sleep(0.6)
        return [{"type": "text", "text": note}, capture()]
    if name not in STEP_ACTIONS:
        raise ToolError(f"unknown tool {name}")
    act(name, a)
    time.sleep(0.6)  # let the screen settle before showing the result
    return [capture()]


def reply(msg_id, result=None, error=None):
    msg = {"jsonrpc": "2.0", "id": msg_id}
    msg.update({"error": error} if error else {"result": result})
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()


def main():
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        method, msg_id = msg.get("method"), msg.get("id")
        if msg_id is None:
            continue  # notification
        if method == "initialize":
            reply(msg_id, {"protocolVersion": msg.get("params", {}).get("protocolVersion", "2025-06-18"),
                           "capabilities": {"tools": {}},
                           "serverInfo": {"name": "desktop", "version": "1.0"}})
        elif method == "tools/list":
            reply(msg_id, {"tools": TOOLS})
        elif method == "tools/call":
            p = msg.get("params", {})
            try:
                reply(msg_id, {"content": call(p.get("name"), p.get("arguments") or {})})
            except (ToolError, KeyError, ValueError, TypeError, OSError, subprocess.SubprocessError) as e:
                reply(msg_id, {"content": [{"type": "text", "text": f"Error: {e}"}], "isError": True})
        elif method == "ping":
            reply(msg_id, {})
        else:
            reply(msg_id, error={"code": -32601, "message": f"Method not found: {method}"})


if __name__ == "__main__":
    main()
