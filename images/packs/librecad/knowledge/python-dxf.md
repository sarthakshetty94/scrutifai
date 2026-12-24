# LibreCAD 2.2.1: draw with a Python script (ezdxf), then open the drawing

For more than a few shapes, write the drawing with the `ezdxf` library and open it in LibreCAD. It is much faster than
clicking or typing commands, and LibreCAD shows the result. Checked on 2.2.1 with ezdxf 1.4.5: the script below wrote plan.dxf and
`librecad /home/agent/output/plan.dxf` opened it in the LibreCAD window. The canvas can look empty at first: use View > Auto Zoom
(Ctrl+F).

```python
import ezdxf
doc = ezdxf.new("R2010", setup=True)        # setup=True adds standard text and dimension styles
doc.units = ezdxf.units.MM
msp = doc.modelspace()
doc.layers.add("WALLS", color=1)
msp.add_lwpolyline([(0, 0), (4000, 0), (4000, 3000), (0, 3000)], close=True, dxfattribs={"layer": "WALLS"})
msp.add_circle((2000, 1500), 300)
msp.add_text("Room 1", height=200, dxfattribs={"layer": "WALLS"}).set_placement((1500, 2500))
dim = msp.add_linear_dim(base=(0, -500), p1=(0, 0), p2=(4000, 0), dimstyle="EZDXF")
dim.render()
doc.saveas("/home/agent/output/plan.dxf")
```

Run it with `python3 /home/agent/scripts/plan.py`, then open it with the desktop_open_app tool, command `librecad /home/agent/output/plan.dxf`.
Work in steps (outline, then details, then dimensions and text): after each step close LibreCAD (Ctrl+Q) and open the
file again so the user sees the drawing grow. To edit an existing DXF, `doc = ezdxf.readfile(path)`.

For PDF or DWG output, open the DXF in LibreCAD and use export-and-save, or convert with `dxf2dwg -y -o /home/agent/output/plan.dwg /home/agent/output/plan.dxf`.
