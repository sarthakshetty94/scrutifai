#!/bin/bash
# Sweet Home 3D: An interior design app for floor plans and furniture layouts.
. /packs/lib.sh

apt_install sweethome3d

pack_done "$(apt_version sweethome3d)"
