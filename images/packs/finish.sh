#!/bin/bash
# The last pack step of a local image build: `bash /packs/finish.sh <pack id> ...` (no ids for a computer with the
# base's programs only). It checks that every chosen pack left its record, then writes
#   /etc/scrutifai/packs.json   what this computer has: the base's version and each pack's id, name, version, size
#                               and programs. desktop_mcp.py's `apps` tool reads it.
#   /knowledge/programs.md      the same list as a note, beside the packs' own notes.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "finish: runs as root, at image build" >&2; exit 1; }

python3 - "$@" <<'EOF'
import json, os, re, sys

ETC = "/etc/scrutifai"
ids = sys.argv[1:]
if len(set(ids)) != len(ids):
    sys.exit("finish: a pack is named twice")
base = json.load(open(f"{ETC}/base.json", encoding="utf-8"))
packs = []
for pack_id in ids:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", pack_id):
        sys.exit(f"finish: bad pack id {pack_id!r}")
    try:
        rec = json.load(open(f"{ETC}/packs/{pack_id}.json", encoding="utf-8"))
    except OSError:
        sys.exit(f"finish: the pack {pack_id} did not install (no record). Its install.sh must end with pack_done.")
    for need in rec.get("needs", []):
        if need not in ids[: ids.index(pack_id)]:
            sys.exit(f"finish: the pack {pack_id} needs {need} before it")
    packs.append({k: rec.get(k) for k in ("id", "name", "version", "category", "installed_mb", "apps")})
extra = sorted(set(f[:-5] for f in os.listdir(f"{ETC}/packs") if f.endswith(".json")) - set(ids))
if extra:
    sys.exit(f"finish: installed but not named: {', '.join(extra)}")

with open(f"{ETC}/packs.json", "w", encoding="utf-8") as f:
    json.dump({"base": base["version"], "packs": packs}, f, indent=1)
    f.write("\n")

lines = ["# Programs on this computer", "",
         "Only these programs are installed. The `apps` tool gives the same list.", "", "## Always there", ""]
def line(a):
    about = f", {a['about']}" if a.get("about") else ""
    return f"- {a['name']}{about}: `{a['command']}`" + ("" if a.get("window") else " (command line)")
lines += [line(a) for a in base["apps"]]
for p in packs:
    lines += ["", f"## {p['name']} {p['version']}".rstrip(), ""] + [line(a) for a in p["apps"]]
    if os.path.isdir(f"/knowledge/{p['id']}"):
        lines.append(f"- Notes: /knowledge/{p['id']}/")
os.makedirs("/knowledge", exist_ok=True)
with open("/knowledge/programs.md", "w", encoding="utf-8") as f:
    f.write("\n".join(lines) + "\n")
print(f"finish: {len(packs)} pack(s): {', '.join(ids) or 'none'}")
EOF
chmod -R a+rX /etc/scrutifai /knowledge /opt/desk/home-skel
