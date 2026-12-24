#!/bin/bash
# Helpers for app packs. Every images/packs/<id>/install.sh starts with `. /packs/lib.sh` and ends with `pack_done`.
# It runs as root while a PC builds its own desktop image (images/local/README.md), on top of
# scrutifai-desktop-base, with the pack's folder at /packs/<id> (read-only) and a download cache at /cache.
#
#   apt_install PKG...            install Debian 13 packages
#   apt_install_backports PKG...  the same from trixie-backports
#   apt_version PKG               the installed version of a package, without Debian's suffix
#   apt_key NAME SHA256 URL       fetch an apt signing key into /etc/apt/keyrings/NAME and check its sha256
#   fetch NAME KIND SHA256 URL    download a file from its maker, check its sha256 and unpack it into /opt/NAME
#   launcher CMD PATH [ARG...]    make /usr/local/bin/CMD, which runs PATH (with ARGs first)
#   pack_done [VERSION]           copy the pack's home/ and knowledge/ folders in, check its commands, write its record
#
# fetch kinds: appimage (unpacked with --appimage-extract, no FUSE needed), appimage1 (a type 1 AppImage, unpacked
# with bsdtar), tar (its single top folder becomes /opt/NAME), tarnested (a .tar holding one AppImage), zip, file (one
# executable or .jar, kept as /opt/NAME/NAME or /opt/NAME/NAME.jar), deb (installed with apt, so its dependencies
# come from Debian 13).
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
# Build steps download through the normal network, never through a run's proxy.
unset HTTP_PROXY HTTPS_PROXY http_proxy https_proxy

die() { echo "pack: $*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "a pack installs as root, at image build"
[ -f /etc/scrutifai/base.json ] || die "this is not a ScrutifAI base image"

PACK_DIR=$(cd "$(dirname "${BASH_SOURCE[1]}")" && pwd)
PACK_ID=$(basename "$PACK_DIR")
[[ $PACK_ID =~ ^[a-z0-9][a-z0-9-]*$ ]] || die "bad pack id: $PACK_ID"
[ -f "$PACK_DIR/pack.json" ] || die "$PACK_ID has no pack.json"
# A script saved with Windows line endings fails in odd ways later, so it stops here.
if grep -q $'\r' "$PACK_DIR/install.sh" "$PACK_DIR/pack.json"; then die "$PACK_ID has Windows line endings (CRLF)"; fi

CACHE=/cache
mkdir -p "$CACHE" 2>/dev/null || CACHE=$(mktemp -d)
HOME_SKEL=/opt/desk/home-skel

_used_mb() { du -sxm / 2>/dev/null | cut -f1; }
_PACK_START_MB=$(_used_mb)
echo "pack $PACK_ID: installing"

apt_install() {
    apt-get update -q
    apt-get install -y --no-install-recommends "$@"
    rm -rf /var/lib/apt/lists/*
}

apt_install_backports() {
    apt-get update -q
    apt-get install -y --no-install-recommends -t trixie-backports "$@"
    rm -rf /var/lib/apt/lists/*
}

apt_version() {
    # 1:9.4.0-1+b2 -> 9.4.0
    dpkg-query -W -f='${Version}' "$1" | sed -E 's/^[0-9]+://; s/[-+~].*$//'
}

apt_key() {
    local name=$1 sha=$2 url=$3
    mkdir -p /etc/apt/keyrings
    curl -fsSL --retry 3 -o "/etc/apt/keyrings/$name" "$url"
    echo "$sha  /etc/apt/keyrings/$name" | sha256sum -c --quiet - >/dev/null 2>&1 || die "the signing key $name is not the one this pack pins"
}

# The download of one pinned file, kept in the cache by its sha256. Prints the file's path.
_download() {
    local name=$1 sha=$2 url=$3
    local file=$CACHE/$sha
    if [ ! -s "$file" ] || ! echo "$sha  $file" | sha256sum -c --quiet - >/dev/null 2>&1; then
        # Mirror networks (download.kde.org, SourceForge) sometimes redirect to a dead mirror; each try asks again.
        local try got=""
        for try in 1 2 3 4 5; do
            if curl -fsSL --retry 3 --retry-all-errors --retry-delay 5 -o "$file.part.$$" "$url"; then got=1; break; fi
            echo "pack $PACK_ID: download of $name failed (try $try)" >&2
            sleep 10
        done
        [ -n "$got" ] || { rm -f "$file.part.$$"; die "could not download $name from $url"; }
        if ! echo "$sha  $file.part.$$" | sha256sum -c --quiet - >/dev/null 2>&1; then
            local have
            have=$(sha256sum "$file.part.$$" | cut -d' ' -f1)
            rm -f "$file.part.$$"
            die "$name from $url is not the file this pack pins (sha256 $have, wanted $sha)"
        fi
        mv "$file.part.$$" "$file"
    fi
    echo "$file"
}

fetch() {
    local name=$1 kind=$2 sha=$3 url=$4
    local file
    file=$(_download "$name" "$sha" "$url")
    local work=/tmp/unpack-$name dest=/opt/$name
    rm -rf "$work" "$dest" && mkdir -p "$work"
    case $kind in
        appimage)
            cp "$file" "$work/app.AppImage" && chmod +x "$work/app.AppImage"
            (cd "$work" && ./app.AppImage --appimage-extract >/dev/null)
            # Newer AppImage runtimes unpack into AppDir and make squashfs-root a link to it.
            mv "$(readlink -f "$work/squashfs-root")" "$dest" ;;
        appimage1)
            command -v bsdtar >/dev/null || die "appimage1 needs bsdtar: apt_install libarchive-tools first"
            mkdir -p "$dest" && bsdtar -xf "$file" -C "$dest" ;;
        tarnested)
            tar -xf "$file" -C "$work"
            local inner
            inner=$(find "$work" -name '*.AppImage' | head -n 1)
            chmod +x "$inner"
            (cd "$work" && "$inner" --appimage-extract >/dev/null)
            mv "$(readlink -f "$work/squashfs-root")" "$dest" ;;
        tar|zip)
            mkdir -p "$work/x"
            if [ "$kind" = tar ]; then tar -xf "$file" -C "$work/x"; else unzip -q "$file" -d "$work/x"; fi
            # A single top folder becomes /opt/<name>; anything else is kept as it is.
            if [ "$(find "$work/x" -mindepth 1 -maxdepth 1 | wc -l)" = 1 ] && [ -d "$(find "$work/x" -mindepth 1 -maxdepth 1)" ]; then
                mv "$(find "$work/x" -mindepth 1 -maxdepth 1)" "$dest"
            else
                mv "$work/x" "$dest"
            fi ;;
        file)
            mkdir -p "$dest"
            case $url in
                *.jar) cp "$file" "$dest/$name.jar" ;;
                *) cp "$file" "$dest/$name" && chmod 755 "$dest/$name" ;;
            esac ;;
        deb)
            cp "$file" "/tmp/$name.deb"
            apt-get update -q
            apt-get install -y --no-install-recommends "/tmp/$name.deb"
            rm -rf "/tmp/$name.deb" /var/lib/apt/lists/* ;;
        *) die "unknown kind $kind for $name" ;;
    esac
    rm -rf "$work"
    if [ -e "$dest" ]; then
        # Some AppImages ship their loader and AppRun.wrapped without the run bit, and keep their build uid (1001 is
        # the recorder user), so the folder is made root-owned and those files runnable.
        chown -R root:root "$dest"
        find "$dest" -type f \( -name 'AppRun*' -o -name 'ld-linux*.so*' \) -exec chmod a+x {} +
        chmod -R a+rX "$dest"
    fi
    echo "pack $PACK_ID: fetched $name"
}

launcher() {
    local cmd=$1 path=$2
    shift 2
    [ -e "$path" ] || die "launcher $cmd: missing $path"
    { printf '#!/bin/sh\nexec %s' "$path"; [ "$#" -gt 0 ] && printf ' %s' "$@"; printf ' "$@"\n'; } > "/usr/local/bin/$cmd"
    chmod 755 "/usr/local/bin/$cmd"
}

pack_done() {
    local version=${1:-}
    if [ -d "$PACK_DIR/home" ]; then
        cp -r "$PACK_DIR/home/." "$HOME_SKEL/"
    fi
    if [ -d "$PACK_DIR/knowledge" ]; then
        mkdir -p "/knowledge/$PACK_ID"
        cp -r "$PACK_DIR/knowledge/." "/knowledge/$PACK_ID/"
    fi
    # A build step may have written settings into the home skeleton as root.
    chown -R root:root "$HOME_SKEL" /knowledge
    chmod -R a+rX "$HOME_SKEL" /knowledge
    rm -rf /tmp/* /var/lib/apt/lists/* /root/.cache 2>/dev/null || true
    mkdir -p /etc/scrutifai/packs
    PACK_VERSION=$version PACK_MB=$(( $(_used_mb) - _PACK_START_MB )) python3 - "$PACK_DIR/pack.json" "/etc/scrutifai/packs/$PACK_ID.json" <<'EOF'
import json, os, shlex, shutil, sys
src, dest = sys.argv[1:3]
pack = json.load(open(src, encoding="utf-8"))
pack_id = os.path.basename(os.path.dirname(src))
if pack.get("id") != pack_id:
    sys.exit(f"pack: pack.json says id {pack.get('id')!r} but its folder is {pack_id!r}")
missing = []
for app in pack.get("apps", []):
    program = shlex.split(app["command"])[0]
    if not shutil.which(program):
        missing.append(f"{app['name']} ({program})")
if missing:
    sys.exit("pack: after the install these commands are not there: " + ", ".join(missing))
if os.environ.get("PACK_VERSION"):
    pack["version"] = os.environ["PACK_VERSION"]
pack["installed_mb"] = int(os.environ["PACK_MB"])
with open(dest, "w", encoding="utf-8") as f:
    json.dump(pack, f, indent=1)
    f.write("\n")
print(f"pack {pack_id}: done, version {pack.get('version')}, {pack['installed_mb']} MB")
EOF
    chmod -R a+rX /etc/scrutifai
}
