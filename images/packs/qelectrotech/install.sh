#!/bin/bash
# QElectroTech: Draws electrical diagrams.
. /packs/lib.sh

fetch qelectrotech appimage ff9ff8a3ae0a9caaec7ae5d139308fc8e11f89b1d3f2518e75aa8bf050a6a8d6 \
    https://github.com/qelectrotech/qelectrotech-source-mirror/releases/download/0.100/QElectroTech_0.100.0-r8590-x86_64.AppImage
launcher qelectrotech /opt/qelectrotech/AppRun

pack_done
