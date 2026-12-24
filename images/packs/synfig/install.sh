#!/bin/bash
# Synfig Studio: 2D vector animation.
. /packs/lib.sh

apt_install libarchive-tools
fetch synfig appimage1 b85aabc26f690a0c150d2143c656c17f358b73abbedf8d01007f15a7a95740e9 \
    https://github.com/synfig/synfig/releases/download/v1.5.5/SynfigStudio-1.5.5-2026.03.15-linux64-79bf7.appimage
launcher synfigstudio /opt/synfig/AppRun

pack_done
