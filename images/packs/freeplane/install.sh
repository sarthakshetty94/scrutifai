#!/bin/bash
# Freeplane: Mind mapping and knowledge management (Java).
. /packs/lib.sh

apt_install default-jre
fetch freeplane deb a251e09f4dfac3fcf8f8f8bb645d8e9147c45bfb39c5ed58615d68141383481a \
    https://github.com/freeplane/freeplane/releases/download/release-1.13.5/freeplane_1.13.5.upstream-1_all.deb

pack_done
