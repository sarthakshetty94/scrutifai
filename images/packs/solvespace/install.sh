#!/bin/bash
# SolveSpace: A small parametric 2D and 3D CAD program with a constraint solver.
. /packs/lib.sh

apt_install solvespace

pack_done "$(apt_version solvespace)"
