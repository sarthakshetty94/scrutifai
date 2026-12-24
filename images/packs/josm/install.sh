#!/bin/bash
# JOSM: The editor for OpenStreetMap data.
. /packs/lib.sh

apt_install_backports josm

pack_done "$(apt_version josm)"
