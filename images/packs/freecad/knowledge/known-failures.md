# FreeCAD 26.3: known failures and what to do instead

- Pocket does nothing after you set `Reversed = True`. Leave `Reversed` at its default for a sketch on the top face.
  See partdesign-pad-and-holes.
- A Pad on an open sketch (lines that do not form a closed loop) ends with `pad.State == ['Touched', 'Invalid']` and `pad.Shape.isNull()` is True.
  `sk.solve()` still returns 0 for an open sketch, so do not use it to check this. Join every line end with a Coincident constraint.
- In the FreeCAD console, `reportlab`, `fitz`, `cairosvg`, `ezdxf` and `openpyxl` are not installed. `numpy`, `scipy`, `matplotlib`, `PIL` and `pandas` are.
  The system `python3` (run it from Bash) also has `ezdxf` and `openpyxl`, but still not `reportlab`, `fitz` or `cairosvg`.
  For a PDF of a drawing, use TechDraw (see export-formats).
- FEM: CalculiX (`/opt/freecad/usr/bin/ccx`, version 2.23) and Gmsh 4.15 (`/opt/freecad/usr/bin/gmsh`) are bundled in FreeCAD and found automatically.
  `/usr/bin/ccx` and `/usr/bin/gmsh` do not exist, so do not set those paths. In a script, `ObjectsFem.makeSolverCalculiXCcxTools` has no `GeometryDimension` property.
- The Python console is hidden when FreeCAD starts. See scripting-console.
