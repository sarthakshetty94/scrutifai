#!/bin/bash
# KiCad: Schematic capture and PCB layout for electronics.
. /packs/lib.sh

fetch kicad tarnested 27e4b4baa85c2181be6b219c22667ce138c20c0148dd2e047ba84dbda480dbb4 \
    https://s3.cern.ch/kicad-downloads/appimage/stable/kicad-10.0.8-x86_64.AppImage.tar
launcher kicad /opt/kicad/AppRun
# The library tables, so KiCad does not ask how to set them up at first start.
mkdir -p "$HOME_SKEL/.config/kicad/10.0"
cp /opt/kicad/share/kicad/template/sym-lib-table /opt/kicad/share/kicad/template/fp-lib-table \
    "$HOME_SKEL/.config/kicad/10.0/"

pack_done
