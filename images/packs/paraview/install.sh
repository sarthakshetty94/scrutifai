#!/bin/bash
# ParaView: Visualises simulation results and large scientific datasets.
. /packs/lib.sh

fetch paraview tar 91eab8deadb0314856c8780fb7ccb272515cfc4bac417766103cb658ec8be7f5 \
    https://www.paraview.org/files/v6.2/ParaView-6.2.1-MPI-Linux-Python3.12-x86_64.tar.gz
launcher paraview /opt/paraview/bin/paraview
launcher pvpython /opt/paraview/bin/pvpython

pack_done
