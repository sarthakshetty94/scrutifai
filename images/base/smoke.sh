#!/bin/bash
# Smoke test for scrutifai-desktop-base and for a local image built on it (base + app packs). Runs inside the
# container, after entrypoint.sh has started the desktop, under the flags a computer runs with:
#   docker run --rm --read-only --user 1000:1000 --tmpfs /tmp:rw,noexec,size=2g \
#     --tmpfs /home/agent:rw,noexec,size=8g,uid=1000 --security-opt no-new-privileges --shm-size=2g \
#     <image> bash /opt/desk/smoke.sh [check ...]
# Checks: office-scripting, desktop-tools, app-list, base-apps, packs, pack:<id> (one pack's programs).
# With no arguments it runs all of them. A program is checked from its entry in /etc/scrutifai/base.json or in the
# pack's record: one with a "window" is started and must show a window that stays; one with a "check" must answer.
# Prints one "OK <check>" or "FAIL <check>" line per check (failure details follow, indented).
# Exit status is the number of failures.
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

# app NAME TITLE_REGEX COMMAND...: launch, wait up to 90 s for a visible window whose title or class matches and
# that stays visible for 3 s (a splash screen that goes away does not count), then close the app.
app() {
    local name=$1 title=$2
    shift 2
    local log=/tmp/smoke-app.log
    setsid "$@" >"$log" 2>&1 &
    local pid=$! found="" seen=0
    for _ in $(seq 1 90); do
        if xdotool search --onlyvisible --name "$title" >/dev/null 2>&1 \
            || xdotool search --onlyvisible --class "$title" >/dev/null 2>&1; then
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
    # LibreOffice and some AppImages leave helpers in other sessions.
    pkill -x soffice.bin 2>/dev/null
    sleep 1
}

# The programs of one source ("base", or a pack id) as lines: kind<TAB>name<TAB>window or empty<TAB>command.
programs() {
    python3 - "$1" <<'EOF'
import json, sys
src = sys.argv[1]
path = "/etc/scrutifai/base.json" if src == "base" else f"/etc/scrutifai/packs/{src}.json"
try:
    apps = json.load(open(path)).get("apps", [])
except OSError:
    sys.exit(f"no record for {src} ({path})")
for a in apps:
    if a.get("window"):
        print("window", a["name"], a["window"], a["command"], sep="\t")
    if a.get("check"):
        print("check", a["name"], "", a["check"], sep="\t")
EOF
}

check_programs() {
    local src=$1 list
    list=$(programs "$src") || { fail "$src" "$list"; return; }
    [ -n "$list" ] || { fail "$src" "no program to check"; return; }
    local kind name window command out
    while IFS=$'\t' read -r kind name window command; do
        if [ "$kind" = window ]; then
            # shellcheck disable=SC2086
            app "$src: $name" "$window" $command
        else
            if out=$(cd "$HOME" && timeout 120 bash -c "$command" 2>&1 </dev/null); then ok "$src: $name"
            else fail "$src: $name" "$command" "$(tail -n 15 <<<"$out")"; fi
        fi
    done <<<"$list"
}

check_base_apps() { check_programs base; }

installed_packs() {
    python3 -c 'import json
try:
    print(" ".join(p["id"] for p in json.load(open("/etc/scrutifai/packs.json"))["packs"]))
except OSError:
    pass'
}

check_packs() {
    local id
    for id in $(installed_packs); do check_programs "$id"; done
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
import docx, odf, pptx  # noqa: F401
print("good")
EOF
)
    if [ "$(tail -n 1 <<<"$out")" = good ]; then ok office-scripting; else fail office-scripting "$out" "$(tail -n 15 "$log")"; fi
    pkill -x soffice.bin 2>/dev/null
    sleep 2
}

# The desktop MCP server over stdio: batch (typing and the clipboard paste), a batch that stops at a bad step, and
# elements (the accessibility tree) on a GTK window.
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

# The `apps` tool names the base's programs and every installed pack's, and nothing else. open_app on a program
# that is not there says so and lists what is.
check_app_list() {
    local out
    out=$(timeout 60 python3 - <<'EOF' 2>&1
import json, os, subprocess
p = subprocess.Popen(["python3", "/opt/desk/desktop_mcp.py"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
def rpc(i, method, params=None):
    p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": i, "method": method, "params": params or {}}) + "\n")
    p.stdin.flush()
    return json.loads(p.stdout.readline())
rpc(1, "initialize")
names = [t["name"] for t in rpc(2, "tools/list")["result"]["tools"]]
assert "apps" in names, names
text = rpc(3, "tools/call", {"name": "apps", "arguments": {}})["result"]["content"][0]["text"]
base = json.load(open("/etc/scrutifai/base.json"))
want = [a["name"] for a in base["apps"]]
if os.path.exists("/etc/scrutifai/packs.json"):
    for pack in json.load(open("/etc/scrutifai/packs.json"))["packs"]:
        want += [a["name"] for a in pack["apps"]]
missing = [n for n in want if n not in text]
assert not missing, (missing, text)
r = rpc(4, "tools/call", {"name": "open_app", "arguments": {"command": "no-such-program-here"}})
t = r["result"]["content"][0]["text"]
assert "not on this computer" in t and "LibreOffice Calc" in t, t
print("good")
EOF
)
    if [ "$(tail -n 1 <<<"$out")" = good ]; then ok app-list; else fail app-list "$out"; fi
}

# No recorder check: it runs as uid 1001 in /rec, which this script cannot do as the agent user. See
# tests/host_agent/test_recorder_docker.py.

if ! wait_desktop; then
    fail desktop "Xvfb did not start" "$(cat /tmp/xfce.log 2>/dev/null)"
    exit 1
fi
# The window manager and the panel come up a moment after the screen.
for _ in $(seq 1 60); do wmctrl -m >/dev/null 2>&1 && break; sleep 0.5; done
ok desktop

checks=("$@")
[ "${#checks[@]}" -eq 0 ] && checks=(office-scripting desktop-tools app-list base-apps packs)
for c in "${checks[@]}"; do
    case $c in
        pack:*) check_programs "${c#pack:}" ;;
        *) "check_${c//-/_}" ;;
    esac
done
exit "$fails"
