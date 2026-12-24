#!/bin/bash
# COLMAP: Builds 3D models from sets of photos (photogrammetry).
. /packs/lib.sh

apt_install colmap

pack_done "$(apt_version colmap)"
