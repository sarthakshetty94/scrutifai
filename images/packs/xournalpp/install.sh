#!/bin/bash
# Xournal++: Handwriting and notes on PDFs and blank pages.
. /packs/lib.sh

# Its toolbar pictures are SVG files: without the SVG loader and the Adwaita icons it stops at start.
apt_install librsvg2-common adwaita-icon-theme
fetch xournalpp deb 76e51d68d56618f11662cdb4921be32d5d89c41da4341db1c7250d70567782b3 \
    https://github.com/xournalpp/xournalpp/releases/download/v1.3.8/xournalpp-1.3.8-Debian-trixie-x86_64.deb

pack_done
