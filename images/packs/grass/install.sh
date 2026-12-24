#!/bin/bash
# GRASS GIS: A GIS for raster, vector and terrain analysis.
. /packs/lib.sh

apt_install grass

pack_done "$(apt_version grass)"
