#!/bin/bash
# GDAL: Command-line tools that convert and inspect map data formats.
. /packs/lib.sh

apt_install gdal-bin

pack_done "$(apt_version gdal-bin)"
