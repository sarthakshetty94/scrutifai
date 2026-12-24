#!/bin/bash
# Firefox: The Firefox web browser, as a second browser beside Chromium.
. /packs/lib.sh

apt_key mozilla.asc 3ecc63922b7795eb23fdc449ff9396f9114cb3cf186d6f5b53ad4cc3ebfbb11f \
    https://packages.mozilla.org/apt/repo-signing-key.gpg
echo 'deb [signed-by=/etc/apt/keyrings/mozilla.asc] https://packages.mozilla.org/apt mozilla main' \
    > /etc/apt/sources.list.d/mozilla.list
printf 'Package: *\nPin: origin packages.mozilla.org\nPin-Priority: 1000\n' > /etc/apt/preferences.d/mozilla
apt_install firefox
# Firefox keeps its own proxy and certificate settings, so a policy sends it through the computer's proxy, trusts
# the PC's certificate (the path the local build puts it at) and turns off saved passwords, as Chromium's setup does.
mkdir -p /etc/firefox/policies
cp "$PACK_DIR/policies.json" /etc/firefox/policies/policies.json
python3 -c 'import json; json.load(open("/etc/firefox/policies/policies.json"))'
# The old command name.
ln -sf /usr/bin/firefox /usr/local/bin/firefox-esr

pack_done "$(apt_version firefox)"
