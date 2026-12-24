#!/bin/bash
# Avogadro: Builds and views molecules in 3D.
. /packs/lib.sh

fetch avogadro appimage 712d6f8e4f4481b6d1305a7ce93c9d1ec90109f5507740efccb2d5ce6e9b2823 \
    https://github.com/OpenChemistry/avogadroapp/releases/download/2.1.0/Avogadro2-x86_64.AppImage
launcher avogadro2 /opt/avogadro/AppRun
# --skip-dialogs answers No to the first-start Python setup and plugin update questions.
launcher avogadro2 /opt/avogadro/AppRun --skip-dialogs

pack_done
