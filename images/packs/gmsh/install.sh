#!/bin/bash
# Gmsh: A 3D finite-element mesh generator.
. /packs/lib.sh

fetch gmsh tar 6c62116e072db29fd1f701fdb9d3d34b46ed5373545063e177b965a008274745 \
    https://gmsh.info/bin/Linux/gmsh-4.15.2-Linux64.tgz
launcher gmsh /opt/gmsh/bin/gmsh

pack_done
