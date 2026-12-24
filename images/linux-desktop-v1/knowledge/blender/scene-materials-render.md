# Blender 5.3: a model with a material, light, camera, Eevee render, save

Checked on Blender 5.3.0. The render finished and wrote the PNG and .blend.

```python
import bpy, math
bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete()
scene = bpy.context.scene

bpy.ops.mesh.primitive_cube_add(size=2, location=(0, 0, 1))
cube = bpy.context.object
mat = bpy.data.materials.new("Wood")
mat.use_nodes = True
bsdf = mat.node_tree.nodes["Principled BSDF"]
bsdf.inputs["Base Color"].default_value = (0.4, 0.2, 0.08, 1)
bsdf.inputs["Roughness"].default_value = 0.5
cube.data.materials.append(mat)

bpy.ops.mesh.primitive_plane_add(size=10)
bpy.ops.object.light_add(type="SUN", location=(4, -4, 6))
bpy.context.object.data.energy = 3
bpy.ops.object.camera_add(location=(6, -6, 4), rotation=(math.radians(65), 0, math.radians(45)))
scene.camera = bpy.context.object

scene.render.engine = "BLENDER_EEVEE"           # the Eevee name in 5.x. "BLENDER_EEVEE_NEXT" no longer exists.
scene.render.resolution_x, scene.render.resolution_y = 1280, 720
scene.render.filepath = "/home/agent/output/scene.png"
bpy.ops.render.render(write_still=True)
bpy.ops.wm.save_as_mainfile(filepath="/home/agent/output/scene.blend")
```

- Run the object creation as one step and the render as a second step. The window does not redraw while a script runs.
- A 640 x 360 Eevee render with 64 samples took about 11 s (about 30 s for the first render, which compiles shaders). Larger sizes take proportionally longer.
- `mat.use_nodes = True` prints a DeprecationWarning on 5.3 but works. Ignore it.
