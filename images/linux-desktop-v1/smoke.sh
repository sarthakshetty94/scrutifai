#!/bin/bash
# Smoke test for scrutifai-desktop:v1. Runs inside the container, after entrypoint.sh has started the desktop:
#   docker run --rm --read-only --tmpfs /tmp:rw,noexec,size=2g --tmpfs /home/agent:rw,noexec,size=8g,uid=1000 \
#     --security-opt no-new-privileges --shm-size=2g scrutifai-desktop:v1 bash /opt/desk/smoke.sh [check ...]
# Prints one "OK <check>" or "FAIL <check>" line per check (failure details follow, indented).
# With no arguments it runs every check. Exit status is the number of failures.
export DISPLAY=${DISPLAY:-:1}
fails=0

ok() { echo "OK $1"; }
fail() {
    echo "FAIL $1"
    shift
    [ "$#" -gt 0 ] && printf '%s\n' "$@" | sed 's/^/    /'
    fails=$((fails + 1))
}

wait_desktop() {
    for _ in $(seq 1 100); do
        [ -f /tmp/desktop-ready ] && xdpyinfo >/dev/null 2>&1 && return 0
        sleep 0.2
    done
    return 1
}

# app NAME TITLE_REGEX COMMAND...: launch, wait up to 60 s for a visible window whose title matches and
# that stays visible for 3 s (a splash screen that goes away does not count), then close the app.
# The window class is tried too: Kdenlive puts its name only in _NET_WM_NAME, which --name does not read.
app() {
    local name=$1 title=$2
    shift 2
    local log=/tmp/smoke-$name.log
    setsid "$@" >"$log" 2>&1 &
    local pid=$! found="" seen=0
    for _ in $(seq 1 60); do
        if xdotool search --onlyvisible --name "$title" >/dev/null 2>&1             || xdotool search --onlyvisible --class "$title" >/dev/null 2>&1; then
            seen=$((seen + 1))
            [ "$seen" -ge 4 ] && { found=1; break; }
        else
            seen=0
        fi
        sleep 1
    done
    if [ -n "$found" ]; then ok "$name"; else fail "$name" "$(tail -n 15 "$log")"; fi
    kill -TERM -- "-$pid" 2>/dev/null
    for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
    kill -KILL -- "-$pid" 2>/dev/null
    wait "$pid" 2>/dev/null
}

check_apps() {
    # LibreCAD opens a first-start "Welcome" dialog (units, language) before its main window.
    app librecad 'LibreCAD|^Welcome$' librecad
    app freecad 'FreeCAD' freecad
    app blender 'Blender' blender
    app qgis 'QGIS' qgis
    app octave 'Octave' octave --gui
    app kdenlive 'Kdenlive' kdenlive
    app libreoffice-calc 'LibreOffice Calc' libreoffice --calc
    app chromium 'Chromium' chromium
}

check_bonsai() {
    # Extensions register as bl_ext.<repo>.<name>, so the key is bl_ext.system.bonsai.
    local out
    out=$(blender --background --python-expr 'import bpy, importlib
keys = [k for k in bpy.context.preferences.addons.keys() if k == "bonsai" or k.endswith(".bonsai")]
for k in keys:
    importlib.import_module(k)
print("BONSAI_ADDONS", keys)' 2>&1)
    if grep -q "BONSAI_ADDONS \['bl_ext.system.bonsai'\]" <<<"$out"; then ok bonsai
    else fail bonsai "$(grep -E 'BONSAI_ADDONS|Error|error' <<<"$out" | tail -n 15)"; fi
}

check_opencode_version() {
    local v
    v=$(opencode --version 2>&1)
    if [ "$v" = "1.19.5" ]; then ok opencode-version; else fail opencode-version "$v"; fi
}

# opencode serve must start without fetching anything: no plugin install, no models.dev, no ripgrep download.
check_opencode_serve() {
    local log=/tmp/smoke-opencode.log code="" details=""
    (cd "$HOME" && exec setsid opencode serve --port 4096 --hostname 127.0.0.1 --print-logs >"$log" 2>&1) &
    for _ in $(seq 1 60); do
        code=$(curl -s -o /tmp/smoke-config.json -w '%{http_code}' http://127.0.0.1:4096/config)
        [ "$code" = 200 ] && break
        sleep 1
    done
    # /find is a text search, which runs ripgrep.
    local find
    find=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:4096/find?pattern=agent")
    sleep 5  # the background plugin dependency install logs after start
    grep -q 'plugins/guard.js' /tmp/smoke-config.json 2>/dev/null || details="guard.js plugin missing from /config"
    [ "$code" = 200 ] || details="$details GET /config returned $code"
    [ "$find" = 200 ] || details="$details GET /find returned $find"
    local bad
    bad=$(grep -E 'level=(ERROR|WARN)|install failed|downloading|EACCES' "$log")
    [ -n "$bad" ] && details="$details log: $bad"
    [ -e "$HOME/.local/share/opencode/bin/rg" ] && details="$details ripgrep was downloaded"
    if [ -z "$details" ]; then ok opencode-serve; else fail opencode-serve "$details"; fi
    pkill -f 'opencode serve' 2>/dev/null
    wait 2>/dev/null
}

# A Python script drives the visible Calc window over UNO (desk_lo), and the saved .xlsx reads back in openpyxl
# with the formula and LibreOffice's computed value.
check_office_scripting() {
    local log=/tmp/smoke-lo.log out
    setsid soffice --calc >"$log" 2>&1 &
    out=$(timeout 120 python3 - <<'EOF' 2>&1
import time, openpyxl
from desk_lo import current, save
for _ in range(60):
    try:
        doc = current()
        if doc.supportsService("com.sun.star.sheet.SpreadsheetDocument"):
            break
    except RuntimeError:
        pass
    time.sleep(1)
sheet = doc.Sheets.getByIndex(0)
sheet.getCellRangeByName("A1").Value = 2
sheet.getCellRangeByName("A2").Value = 5
sheet.getCellRangeByName("A3").Formula = '=IF(COUNT(A1:A2)=2;A2-A1;"")'
save(doc, "/tmp/smoke-lo.xlsx")
save(doc, "/tmp/smoke-lo.pdf")
ws = openpyxl.load_workbook("/tmp/smoke-lo.xlsx").active
values = openpyxl.load_workbook("/tmp/smoke-lo.xlsx", data_only=True).active
assert ws["A3"].value == '=IF(COUNT(A1:A2)=2,A2-A1,"")', ws["A3"].value
assert values["A3"].value == 3, values["A3"].value
assert open("/tmp/smoke-lo.pdf", "rb").read(5) == b"%PDF-"
import docx, odf  # noqa: F401
print("good")
EOF
)
    if [ "$(tail -n 1 <<<"$out")" = good ]; then ok office-scripting; else fail office-scripting "$out" "$(tail -n 15 "$log")"; fi
    command -v xclip >/dev/null && command -v wmctrl >/dev/null || fail office-scripting-tools "xclip or wmctrl missing"
    pkill -x soffice.bin 2>/dev/null
    sleep 2
}

# The desktop MCP server over stdio, as opencode runs it: batch (typing and the clipboard paste), a batch that
# stops at a bad step, and elements (the accessibility tree) on a GTK window.
check_desktop_tools() {
    rm -f /tmp/smoke-type.txt
    setsid mousepad /tmp/smoke-type.txt >/tmp/smoke-mousepad.log 2>&1 &
    for _ in $(seq 1 30); do xdotool search --onlyvisible --name 'smoke-type' >/dev/null 2>&1 && break; sleep 1; done
    sleep 2
    local out
    out=$(timeout 120 python3 - <<'EOF' 2>&1
import json, subprocess, time
p = subprocess.Popen(["python3", "/opt/desk/desktop_mcp.py"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
def rpc(i, method, params=None):
    p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": i, "method": method, "params": params or {}}) + "\n")
    p.stdin.flush()
    return json.loads(p.stdout.readline())
rpc(1, "initialize")
names = [t["name"] for t in rpc(2, "tools/list")["result"]["tools"]]
assert "batch" in names and "elements" in names, names
long = "The quick brown fox jumps over the lazy dog, pasted through the clipboard in one go."
r = rpc(3, "tools/call", {"name": "batch", "arguments": {"steps": [
    {"action": "move", "x": 5, "y": 5}, {"action": "type", "text": "short\n" + long}, {"action": "key", "keys": "ctrl+s"}]}})
c = r["result"]["content"]
assert c[0]["text"].startswith("Ran all 3"), c[0]
assert c[1]["type"] == "image", c[1]["type"]
time.sleep(1)
got = open("/tmp/smoke-type.txt").read()
assert got.rstrip("\n") == "short\n" + long, repr(got)
r = rpc(4, "tools/call", {"name": "batch", "arguments": {"steps": [{"action": "key", "keys": "End"}, {"action": "bogus"}]}})
assert r["result"]["content"][0]["text"].startswith("Step 2 has no valid action"), r
r = rpc(5, "tools/call", {"name": "elements", "arguments": {}})
text = r["result"]["content"][0]["text"]
assert text.startswith("Window") and "click (" in text, text
r = rpc(6, "tools/call", {"name": "elements", "arguments": {"query": "file"}})
assert '"File"' in r["result"]["content"][0]["text"], r["result"]["content"][0]["text"]
print("good")
EOF
)
    if [ "$(tail -n 1 <<<"$out")" = good ]; then ok desktop-tools; else fail desktop-tools "$out" "$(tail -n 5 /tmp/smoke-mousepad.log)"; fi
    pkill -x mousepad 2>/dev/null
    sleep 1
}

# No recorder check: it runs as uid 1001 in /rec, which this script cannot do as the agent user. See
# tests/host_agent/test_recorder_docker.py.

check_inputlog() {
    python3 /opt/desk/inputlog.py start || { fail inputlog "start failed: $(cat /tmp/inputlog.log)"; return; }
    xdotool mousemove --sync 200 150 click 1
    xdotool type --delay 50 'hi'
    xdotool key Return ctrl+s
    sleep 1
    python3 /opt/desk/inputlog.py stop
    local out
    out=$(python3 - <<'EOF'
import json
recs = [json.loads(line) for line in open("/tmp/input.jsonl")]
kinds = [(r["type"], r.get("button") or r.get("text") or r.get("key")) for r in recs]
assert kinds == [("click", "left"), ("text", "hi"), ("key", "Return"), ("key", "ctrl+s")], kinds
assert (recs[0]["x"], recs[0]["y"]) == (200, 150), recs[0]
assert all(isinstance(r["t"], float) and isinstance(r["window"], str) for r in recs), recs
print("good")
EOF
)
    if [ "$out" = good ]; then ok inputlog; else fail inputlog "$out" "$(cat /tmp/input.jsonl)" "$(cat /tmp/inputlog.log)"; fi
    if [ -e /tmp/inputlog.pid ]; then fail inputlog-stop "pid file left behind"; fi
}

if ! wait_desktop; then
    fail desktop "Xvfb did not start" "$(cat /tmp/xfce.log 2>/dev/null)"
    exit 1
fi

checks=("$@")
[ "${#checks[@]}" -eq 0 ] && checks=(apps bonsai opencode-version opencode-serve inputlog office-scripting desktop-tools)
for c in "${checks[@]}"; do
    "check_${c//-/_}"
done
exit "$fails"
