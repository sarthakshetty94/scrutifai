#!/bin/bash
# GnuCash: Double-entry accounting for people and small businesses.
. /packs/lib.sh

apt_install gnucash
# No Tip of the Day at start.
cp "$PACK_DIR/dconf-00-gnucash" /etc/dconf/db/local.d/00-gnucash
dconf update

pack_done "$(apt_version gnucash)"
