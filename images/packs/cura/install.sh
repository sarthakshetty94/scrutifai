#!/bin/bash
# UltiMaker Cura: A slicer that prepares 3D models for 3D printers.
. /packs/lib.sh

fetch cura appimage 988a2a67cce7ee7b9b9a843aad65ec4754d2ceb0a72e70eeaf884b995b75990f \
    https://github.com/Ultimaker/Cura/releases/download/5.14.0/UltiMaker-Cura-5.14.0-linux-X64.AppImage
launcher cura /opt/cura/AppRun

pack_done
