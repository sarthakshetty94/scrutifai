#!/bin/bash
# FontForge: A font editor.
. /packs/lib.sh

fetch fontforge appimage bf72ec45305c663da7d2288822b7d2cfc37846716322bdca4075273c0cef8294 \
    https://github.com/fontforge/fontforge/releases/download/20251009/FontForge-2025-10-09-Linux-x86_64.AppImage
launcher fontforge /opt/fontforge/AppRun

pack_done
