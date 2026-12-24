# FreeCAD 26.3: plate with a Part Design body, constrained sketch, pad and through holes

Checked on FreeCAD 26.3.0. Volume after the pad is 86400 mm3 (120 x 60 x 12), after the holes 84515 mm3.

```python
import FreeCAD as App, Part, Sketcher
doc = App.newDocument("Plate")
body = doc.addObject("PartDesign::Body", "Body")
sk = body.newObject("Sketcher::SketchObject", "Sketch")
sk.AttachmentSupport = (doc.getObject("XY_Plane"), [""])
sk.MapMode = "FlatFace"
pts = [App.Vector(0,0,0), App.Vector(120,0,0), App.Vector(120,60,0), App.Vector(0,60,0)]
for i in range(4):
    sk.addGeometry(Part.LineSegment(pts[i], pts[(i+1)%4]))
for i in range(4):
    sk.addConstraint(Sketcher.Constraint("Coincident", i, 2, (i+1)%4, 1))
sk.addConstraint(Sketcher.Constraint("Horizontal", 0))
sk.addConstraint(Sketcher.Constraint("Horizontal", 2))
sk.addConstraint(Sketcher.Constraint("Vertical", 1))
sk.addConstraint(Sketcher.Constraint("Vertical", 3))
sk.addConstraint(Sketcher.Constraint("Coincident", 0, 1, -1, 1))
sk.addConstraint(Sketcher.Constraint("DistanceX", 0, 1, 0, 2, 120))
sk.addConstraint(Sketcher.Constraint("DistanceY", 1, 1, 1, 2, 60))
pad = body.newObject("PartDesign::Pad", "Pad")
pad.Profile = sk
pad.Length = 12
doc.recompute()

# Holes: a sketch on the top face (offset 12 in Z), cut with a Pocket through all.
sk2 = body.newObject("Sketcher::SketchObject", "HoleSketch")
sk2.AttachmentSupport = (doc.getObject("XY_Plane"), [""])
sk2.MapMode = "FlatFace"
sk2.AttachmentOffset = App.Placement(App.Vector(0, 0, 12), App.Rotation())
sk2.addGeometry(Part.Circle(App.Vector(20, 30, 0), App.Vector(0, 0, 1), 5))
sk2.addGeometry(Part.Circle(App.Vector(100, 30, 0), App.Vector(0, 0, 1), 5))
pocket = body.newObject("PartDesign::Pocket", "Pocket")
pocket.Profile = sk2
pocket.Type = 1   # ThroughAll
doc.recompute()
```

Notes:
- Use `body.newObject(...)` for sketches and features so they join the body. `doc.addObject` leaves them outside it.
- Pocket cuts opposite to the sketch normal. A sketch on the top face cuts down into the part with the default direction.
  Setting `pocket.Reversed = True` there cuts into empty space and the volume does not change. Check `pocket.Shape.Volume` after `doc.recompute()`.
- The attachment property is `AttachmentSupport`. The old name `Support` raises AttributeError.
- Name a sketch plane with `doc.getObject("XY_Plane")`. `XZ_Plane` and `YZ_Plane` exist in a new body too.
