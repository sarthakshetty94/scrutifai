#!/bin/bash
# SAGA GIS: A GIS for terrain analysis and geoscientific processing.
. /packs/lib.sh

apt_install saga

pack_done "$(apt_version saga)"
