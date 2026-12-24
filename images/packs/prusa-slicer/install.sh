#!/bin/bash
# PrusaSlicer: A slicer that turns 3D models into print files for 3D printers.
. /packs/lib.sh

apt_install prusa-slicer

pack_done "$(apt_version prusa-slicer)"
