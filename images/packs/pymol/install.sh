#!/bin/bash
# PyMOL: A molecular viewer for proteins and other 3D structures.
. /packs/lib.sh

apt_install pymol

pack_done "$(apt_version pymol)"
