#!/bin/bash
# Fritzing: Breadboard, schematic and PCB views for hobby electronics.
. /packs/lib.sh

apt_install fritzing
# Debian's /usr/bin/fritzing sets up the parts folder in the home folder, then copies the Fritzing binary there
# and runs it. Home may be noexec in a run, so that last step fails. This launcher keeps the setup, skips the copy
# and the version check that runs the copy, and runs the binary from /usr/bin with the app and parts folders named.
sed -e '/^global_version=/,$d' -e 's#cp ${FRITZING_REAL} ${LOCAL_FRITZING}/app/Fritzing#true#' /usr/bin/fritzing \
    > /usr/local/lib/fritzing-setup.sh
if grep -q '^exec ' /usr/local/lib/fritzing-setup.sh; then die "fritzing: the setup script still runs the binary"; fi
if grep -q 'cp ${FRITZING_REAL}' /usr/local/lib/fritzing-setup.sh; then die "fritzing: the copy is still there"; fi
cat > /usr/local/bin/fritzing <<'SH'
#!/bin/sh
sh /usr/local/lib/fritzing-setup.sh
L="$HOME/.local/lib/fritzing"
exec /usr/bin/fritzing.real -f "$L/app" -parts "$L/fritzing-parts" "$@"
SH
chmod 755 /usr/local/bin/fritzing

pack_done "$(apt_version fritzing)"
