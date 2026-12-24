#!/bin/bash
# Visual Studio Code: Microsoft's code editor.
. /packs/lib.sh

# The key's sha256 was computed from the download on 2026-12-23: Microsoft publishes none.
apt_key microsoft.asc 2fa9c05d591a1582a9aba276272478c262e95ad00acf60eaee1644d93941e3c6 \
    https://packages.microsoft.com/keys/microsoft.asc
echo 'deb [arch=amd64 signed-by=/etc/apt/keyrings/microsoft.asc] https://packages.microsoft.com/repos/code stable main' \
    > /etc/apt/sources.list.d/vscode.list
# The package offers to add Microsoft's repository a second time, with another key path. apt then refuses to
# update at all, which would break every pack after this one. So the offer is answered with no.
echo "code code/add-microsoft-repo boolean false" | debconf-set-selections
apt_install code
# Its own sandbox cannot start inside a computer (no new privileges), and there is no keyring to store passwords in.
# On a Windows PC the computers run on Docker's WSL kernel: the editor then stops to ask whether it should be
# installed in Windows instead. DONT_PROMPT_WSL_INSTALL answers that.
cat > /usr/local/bin/code <<'SH'
#!/bin/sh
export DONT_PROMPT_WSL_INSTALL=1
exec /usr/bin/code --no-sandbox --password-store=basic "$@"
SH
chmod 755 /usr/local/bin/code
apt-get update -q && rm -rf /var/lib/apt/lists/*

pack_done "$(apt_version code)"
