#!/bin/bash
# TeXstudio: An editor for writing LaTeX, with a PDF preview.
. /packs/lib.sh

fetch texstudio appimage 68895bc16a19876b2c6fd7c0d9bfe6518dbcdf5cbf6f68401cc38e0f33b47ded \
    https://github.com/texstudio-org/texstudio/releases/download/4.9.10/texstudio-4.9.10-x86_64.AppImage
launcher texstudio /opt/texstudio/AppRun

pack_done
