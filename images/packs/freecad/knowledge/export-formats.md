# FreeCAD 26.3: save and export to /home/agent/output

Run these in the console after the model exists. Checked on 26.3.0 (files were written and non-empty).

```python
import FreeCAD as App, Import, Mesh
doc = App.ActiveDocument
body = doc.getObject("Body")
doc.saveAs("/home/agent/output/plate.FCStd")
Import.export([body], "/home/agent/output/plate.step")   # STEP
Mesh.export([body], "/home/agent/output/plate.stl")      # STL
```

Technical drawing to PDF (TechDraw), checked from a script in the GUI:

```python
import FreeCAD as App, FreeCADGui as Gui, TechDrawGui
doc = App.ActiveDocument
body = doc.getObject("Body")
page = doc.addObject("TechDraw::DrawPage", "Page")
tpl = doc.addObject("TechDraw::DrawSVGTemplate", "Template")
tpl.Template = App.getResourceDir() + "Mod/TechDraw/Templates/ISO/A4_Landscape_blank.svg"
page.Template = tpl
view = doc.addObject("TechDraw::DrawViewPart", "Front")
page.addView(view)
view.Source = [body]
view.Direction = App.Vector(0, -1, 0)   # front view
view.Scale = 0.8
view.X = 100
view.Y = 120
doc.recompute()
page.ViewObject.doubleClicked()   # open the page tab first
Gui.updateGui()
TechDrawGui.exportPageAsPdf(page, "/home/agent/output/plate_drawing.pdf")
```

- Templates live in `App.getResourceDir() + "Mod/TechDraw/Templates/"`. The A4 landscape blank one is `ISO/A4_Landscape_blank.svg`. A path without `ISO/` fails with "Could not read the new template file".
- Open the page tab (the `doubleClicked()` line) before `exportPageAsPdf`. Without it FreeCAD writes a 0 byte PDF and crashes.
- Saving over an existing .FCStd leaves a backup such as `plate.20261208-100457.FCBak` in the same folder. Delete such files so the user only sees deliverables.
- To check a PDF, open it in Chromium (`chromium file:///home/agent/output/plate_drawing.pdf`). `pdftoppm` and `pdftotext` are installed too, for example `pdftoppm -r 60 -png file.pdf /tmp/page`.
