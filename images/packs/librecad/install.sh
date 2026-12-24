#!/bin/bash
# LibreCAD: A 2D CAD program for technical drawings and floor plans (DXF).
. /packs/lib.sh

fetch librecad appimage f2d86e6a40ec684b758c821eff3496a7d36e69f17519cde0b508a66d72c5754c \
    https://github.com/LibreCAD/LibreCAD/releases/download/v2.2.1.6/LibreCAD-v2.2.1.6-x86_64.AppImage
launcher librecad /opt/librecad/AppRun

pack_done
