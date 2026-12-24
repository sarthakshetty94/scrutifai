#!/bin/bash
# Jmol: A viewer for chemical structures in 3D (Java).
. /packs/lib.sh

apt_install default-jre
fetch jmol tar 2f45a5f9f8c02743273c2db9a3d67d20487b055310ea5df1aa9a65df80f0c43d \
    https://downloads.sourceforge.net/project/jmol/Jmol/Version%2016.5/Jmol%2016.5.7/Jmol-16.5.7-binary.tar.gz
launcher jmol /opt/jmol/jmol.sh

pack_done
