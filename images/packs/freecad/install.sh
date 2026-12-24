#!/bin/bash
# FreeCAD: A 3D CAD modeller for parts and assemblies, with stress analysis (FEM).
. /packs/lib.sh

fetch freecad appimage e2028091b1e4168ce75f62f49e9a6694932f7865911a712efed1368ee96c39b2 \
    https://github.com/FreeCAD/FreeCAD/releases/download/26.3/FreeCAD_26.3-Linux-x86_64.AppImage
launcher freecad /opt/freecad/AppRun
launcher freecadcmd /opt/freecad/usr/bin/freecadcmd
# FreeCAD asks Gmsh for one thread per CPU. Multi-threaded Gmsh gave corrupt second-order meshes in 11 of 21 test
# runs (stress spikes or a part 7-9% too stiff), and one thread was correct every time.
f=$(find /opt/freecad -path '*Mod/Fem/femmesh/gmshtools.py' | head -n 1)
test -n "$f"
sed -i 's/General.NumThreads = {cpu_count};/General.NumThreads = 1;/' "$f"
grep -q "General.NumThreads = 1;" "$f"

pack_done
