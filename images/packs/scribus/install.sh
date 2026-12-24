#!/bin/bash
# Scribus: Desktop publishing for brochures, posters and books.
. /packs/lib.sh

fetch scribus appimage aa2c175b7ff6676f5e94460635d16b233da11c11ec1a37648359808684df2fc2 \
    https://downloads.sourceforge.net/project/scribus/scribus/1.6.7/scribus-1.6.7-linux-x86_64.AppImage
launcher scribus /opt/scribus/AppRun

pack_done
