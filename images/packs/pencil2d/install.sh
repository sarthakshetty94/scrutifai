#!/bin/bash
# Pencil2D: Hand-drawn 2D animation.
. /packs/lib.sh

fetch pencil2d appimage 4034b036258b6a13d4540911ebce085f31ee18a9dacf438845ac71998d42ff91 \
    https://github.com/pencil2d/pencil/releases/download/v0.7.2/pencil2d-linux-amd64-v0.7.2.AppImage
launcher pencil2d /opt/pencil2d/AppRun

pack_done
