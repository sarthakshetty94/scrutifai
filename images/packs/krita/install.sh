#!/bin/bash
# Krita: A digital painting and illustration program.
. /packs/lib.sh

fetch krita appimage 05bfa8e17d61c5f626842892f48c9074503708d1ddd1d87ad841dd2d2af19fa8 \
    https://download.kde.org/stable/krita/5.3.5/krita-5.3.5-x86_64.AppImage
launcher krita /opt/krita/AppRun

pack_done
