#!/bin/bash
# darktable: A raw photo developer and photo workflow tool.
. /packs/lib.sh

fetch darktable appimage 4b0d1c737a2a18c7d8afb81aa3daaf25930bbe541dda98e6354dabd5c2e4dc36 \
    https://github.com/darktable-org/darktable/releases/download/release-5.6.2/Darktable-5.6.2-x86_64.AppImage
launcher darktable /opt/darktable/AppRun

pack_done
