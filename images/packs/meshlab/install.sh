#!/bin/bash
# MeshLab: Cleans, repairs and converts 3D triangle meshes.
. /packs/lib.sh

fetch meshlab tar 30b9e7268f9fe27754a1490a024ac3cc9548552def0fc1ba430d27f8e4261c30 \
    https://github.com/cnr-isti-vclab/meshlab/releases/download/MeshLab-2025.07/MeshLab2025.07-linux_x86_64.tar.gz
launcher meshlab /opt/meshlab/usr/bin/meshlab

pack_done
