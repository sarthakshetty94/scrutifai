#!/bin/bash
# Veusz: Makes publication-ready scientific plots.
. /packs/lib.sh

fetch veusz tar bf90875dc427b791d1d81a6488695be431e2a7d12b6c0d284d00c26d3a24f020 \
    https://github.com/veusz/veusz/releases/download/veusz-4.2.1/veusz-4.2.1-linux-x86_64.tar.xz
launcher veusz /opt/veusz/veusz

pack_done
