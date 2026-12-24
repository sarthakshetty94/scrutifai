#!/bin/bash
# Scilab: A numerical computing environment, with Xcos for block diagrams.
. /packs/lib.sh

fetch scilab tar 00fdc3068febee9fffe35f5460b49615dd511fc7a900d3ab7e65abf80227d586 \
    https://oos.eu-west-2.outscale.com/scilab-releases/2027.0.0/scilab-2027.0.0.bin.x86_64-linux-gnu.tar.xz
launcher scilab /opt/scilab/bin/scilab

pack_done
