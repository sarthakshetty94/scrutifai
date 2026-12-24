# Blender 5.3 with Bonsai 0.9: build and save an IFC model from a script

Bonsai is enabled in the image. Checked on Blender 5.3.0 with Bonsai 0.9.0post1 (IFC4).

```python
import bpy
import bonsai.tool as tool
from bonsai.bim.ifc import IfcStore

bpy.ops.bim.create_project()          # IFC4 project with a default site, building and storey
ifc = IfcStore.get_file()

bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 1.5))
wall = bpy.context.object
wall.scale = (6, 0.2, 3)              # 6 m long, 0.2 m thick, 3 m high
bpy.ops.object.transform_apply(scale=True)
wall.name = "Wall-1"
bpy.ops.bim.assign_class(ifc_class="IfcWall", predefined_type="STANDARD", userdefined_type="")

element = tool.Ifc.get_entity(wall)   # the IfcWall entity for the Blender object
print(element)

import ifcopenshell.api
brick = ifcopenshell.api.run("material.add_material", ifc, name="Brick", category="brick")
ifcopenshell.api.run("material.assign_material", ifc, products=[element], material=brick)

bpy.ops.bim.save_project(filepath="/home/agent/output/model.ifc", should_save_as=True)
```

What this gave: one IfcWall inside "My Storey" (IfcBuildingStorey), a Brick material on it, and a saved .ifc file.

- Pattern for every element: make a Blender mesh object of the right size, then call `assign_class`. These pairs all returned FINISHED:
  IfcSlab/FLOOR, IfcDoor/DOOR, IfcWindow/WINDOW, IfcColumn/COLUMN, IfcBeam/BEAM, IfcRoof/FLAT_ROOF.
- The same classes can be assigned in the window from the Bonsai sidebar panels. The script route is faster for many elements.
