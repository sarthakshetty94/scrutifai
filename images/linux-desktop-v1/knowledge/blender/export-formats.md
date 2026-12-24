# Blender 5.3: export formats and where to save

Save every deliverable to /home/agent/output. These calls were run on 5.3.0 and each wrote a non-empty file.
They export the visible scene objects, so run them after the model is built.

```python
import bpy
bpy.ops.wm.save_as_mainfile(filepath="/home/agent/output/model.blend")
bpy.ops.wm.stl_export(filepath="/home/agent/output/model.stl")
bpy.ops.wm.obj_export(filepath="/home/agent/output/model.obj")       # also writes model.mtl
bpy.ops.export_scene.gltf(filepath="/home/agent/output/model.glb")   # .glb is binary glTF
```

- Rendered image: set `scene.render.filepath` and call `bpy.ops.render.render(write_still=True)`. See scene-materials-render.
- Video from ffmpeg: `ffmpeg` is installed in Bash. Render frames as PNG, then
  `ffmpeg -framerate 24 -i frame_%04d.png -c:v libx264 -pix_fmt yuv420p out.mp4`.
- IFC from Bonsai: see bonsai-ifc.
