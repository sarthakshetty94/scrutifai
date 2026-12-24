#!/bin/bash
# Build a test image with one pack (or several) on the base image and start its programs. For people who write
# packs. Needs Docker, Python 3 and the base image (docker build -f images/base/Dockerfile
# -t scrutifai-desktop-base:dev images). Run it from the repository root:
#
#   bash images/packs/test-pack.sh blender            one pack (the packs it needs are added)
#   bash images/packs/test-pack.sh gimp,inkscape      several
#   bash images/packs/test-pack.sh recommended        the recommended set
#   KEEP=1 bash images/packs/test-pack.sh blender     keep the image scrutifai-pack-test:<name> afterwards
#
# It builds the image the way a PC builds its own (images/local/README.md), with a throwaway certificate made
# inside a container, then runs the image's smoke test for the packs under the options a computer runs with. The
# last line gives each pack's version and the disk space it added: put those in pack.json as version and size_mb,
# and set "tested": true.
set -euo pipefail
export MSYS_NO_PATHCONV=1  # Git Bash on Windows must not rewrite the /paths given to docker
spec=${1:?give a pack id, ids with commas between, or recommended}
base=${BASE:-scrutifai-desktop-base:dev}
root=$(cd "$(dirname "$0")/../.." && pwd)
command -v cygpath >/dev/null && root=$(cygpath -m "$root")
python=$(command -v python3 || command -v python)
name=$(printf '%s' "$spec" | tr -c 'a-z0-9\n' '-' | cut -c1-60)
image=${IMAGE:-scrutifai-pack-test:$name}

work=$(mktemp -d)
command -v cygpath >/dev/null && work=$(cygpath -m "$work")
trap 'rm -rf "$work"' EXIT
cp -r "$root/images/packs" "$work/packs"
"$python" "$root/images/local/generate.py" --base "$base" --packs "$spec" > "$work/Dockerfile"
# A certificate for this test only. Its key is written to /dev/null inside the container and never exists outside.
docker run --rm --entrypoint openssl "$base" req -x509 -newkey rsa:2048 -nodes -keyout /dev/null \
    -subj "/CN=pack test, throwaway" -days 2 2>/dev/null > "$work/proxy-ca.crt"

docker build --progress=plain -t "$image" "$work"

code=0
docker run --rm --read-only --user 1000:1000 --network none --security-opt no-new-privileges --pids-limit 4096 \
    --shm-size=2g --tmpfs /tmp:rw,noexec,size=2g --tmpfs /home/agent:rw,noexec,size=8g,uid=1000 \
    "$image" bash /opt/desk/smoke.sh app-list packs || code=$?
docker run --rm --entrypoint python3 "$image" -c 'import json
for p in json.load(open("/etc/scrutifai/packs.json"))["packs"]:
    print("%s: version %s, %s MB" % (p["id"], p["version"], p["installed_mb"]))'
[ "${KEEP:-}" = 1 ] || docker image rm "$image" >/dev/null
if [ "$code" -ne 0 ]; then echo "$code check(s) failed"; else echo "all checks passed"; fi
exit "$code"
