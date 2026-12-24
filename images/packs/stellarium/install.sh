#!/bin/bash
# Stellarium: A planetarium that shows the sky from any place and time.
. /packs/lib.sh

fetch stellarium appimage c1297da651217b2566d00f934d300ce9c666e3ee94a6bcb26832cf1a42641e94 \
    https://github.com/Stellarium/stellarium/releases/download/v26.3/Stellarium-26.3-qt6-x86_64.AppImage
launcher stellarium /opt/stellarium/AppRun

pack_done
