#!/bin/bash
# Hugin: Stitches overlapping photos into panoramas.
. /packs/lib.sh

apt_install hugin

pack_done "$(apt_version hugin)"
