#!/bin/bash
# Downloads every app in upstream-apps.txt, checks its sha256 and unpacks it into /out/opt/<name> (.deb files go to
# /out/debs). Runs in the Dockerfile's fetch stage. Downloads are kept in /cache by sha256 (a BuildKit cache mount),
# so a rebuild does not fetch an unchanged file again. Several files download at once.
set -euo pipefail
manifest=$1
mkdir -p /out/opt /out/debs /cache

fetch_one() {
    set -euo pipefail
    local name=$1 kind=$2 sha=$3 url=$4
    local file=/cache/$sha
    if [ ! -s "$file" ] || ! echo "$sha  $file" | sha256sum -c --quiet - 2>/dev/null; then
        # Mirror networks (download.kde.org, SourceForge) sometimes redirect to a dead mirror; each try asks again.
        local try
        for try in 1 2 3 4 5; do
            curl -fsSL --retry 3 --retry-all-errors --retry-delay 5 -o "$file.part" "$url" && break
            echo "download of $name failed (try $try)" >&2
            sleep 10
        done
        echo "$sha  $file.part" | sha256sum -c --quiet - || { echo "sha256 mismatch for $name: $(sha256sum "$file.part" 2>&1)" >&2; return 1; }
        mv "$file.part" "$file"
    fi
    local work=/tmp/unpack-$name dest=/out/opt/$name
    rm -rf "$work" && mkdir -p "$work"
    case $kind in
        appimage)
            cp "$file" "$work/app.AppImage" && chmod +x "$work/app.AppImage"
            (cd "$work" && ./app.AppImage --appimage-extract >/dev/null)
            # Newer AppImage runtimes unpack into AppDir and make squashfs-root a link to it.
            mv "$(readlink -f "$work/squashfs-root")" "$dest" ;;
        appimage1)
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
            cp "$file" "/out/debs/$name.deb" ;;
        *) echo "unknown kind $kind for $name" >&2; return 1 ;;
    esac
    rm -rf "$work"
    echo "fetched $name"
}
export -f fetch_one

grep -vE '^\s*(#|$)' "$manifest" | awk '{print $1, $2, $3, $4}' | xargs -P 6 -L 1 bash -c 'fetch_one "$@"' _
# Every app must be there: xargs stops on the first failure but other downloads may still be finishing.
grep -vE '^\s*(#|$)' "$manifest" | while read -r name kind _; do
    if [ "$kind" = deb ]; then test -s "/out/debs/$name.deb"; else test -e "/out/opt/$name"; fi \
        || { echo "missing $name" >&2; exit 1; }
done
# Some AppImages ship their loader and AppRun.wrapped without the run bit, and keep their build uid (1001 is
# the recorder user in the desktop), so /opt is made root-owned and those files runnable.
chown -R root:root /out/opt
find /out/opt -type f \( -name 'AppRun*' -o -name 'ld-linux*.so*' \) -exec chmod a+x {} +
chmod -R a+rX /out/opt
