"""FreeCAD, without a window: a FreeCAD document, STEP or IGES file to one STL mesh.

freecadcmd -c "import sys; sys.argv = ['freecad_mesh', <source>, <stl>]; exec(open('freecad_mesh.py').read())"

From a document, the top-level objects with solids are meshed (the result of a feature tree, not every step of it).
"""

import sys

import FreeCAD
import Mesh
import MeshPart
import Part

src, stl = sys.argv[-2], sys.argv[-1]
if src.lower().endswith(".fcstd"):
    doc = FreeCAD.openDocument(src)
    objects = [o for o in doc.Objects if hasattr(o, "Shape") and not o.Shape.isNull()]
    shapes = [o.Shape for o in objects if not o.InList and o.Shape.Solids]
    if not shapes:
        shapes = [o.Shape for o in objects if o.Shape.Faces]
else:
    shapes = [Part.read(src)]
mesh = Mesh.Mesh()
for shape in shapes:
    mesh.addMesh(MeshPart.meshFromShape(Shape=shape, LinearDeflection=0.5, AngularDeflection=0.5))
if mesh.CountFacets == 0:
    raise SystemExit("nothing to mesh")
mesh.write(stl)
