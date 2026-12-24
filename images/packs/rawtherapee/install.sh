#!/bin/bash
# RawTherapee: A raw photo processor.
. /packs/lib.sh

fetch rawtherapee appimage 746a3509a234804c3a5f66649006ac29ac67f193a8559d2297357949a890b097 \
    https://github.com/RawTherapee/RawTherapee/releases/download/5.13/RawTherapee_5.13_x86_64_release.AppImage
launcher rawtherapee /opt/rawtherapee/AppRun

pack_done
