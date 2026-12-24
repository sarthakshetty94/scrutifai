#!/bin/bash
# OpenSCAD: A 3D modeller where the shape is written as a short script.
. /packs/lib.sh

apt_install openscad

pack_done "$(apt_version openscad)"
