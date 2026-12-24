# Blender 5.3: known failures and what to do instead

- `bpy.ops.wm.read_factory_settings(...)` in a script prints dozens of "Failed to remove ... Read-only file system" lines
  (it tries to remove the Bonsai wheels on the read-only root), and a following `export_scene.gltf` still wrote no .glb file on 5.3.0.
  Clear the scene with `select_all` and `delete` instead (see scripting-console).
- The Scripting tab is off screen at 1280 px. Use Ctrl+Page Down over the 3D view to reach it.
- The Eevee engine id is `BLENDER_EEVEE`. `BLENDER_EEVEE_NEXT` was the 4.x name and now raises a TypeError.
- On first start Blender shows "Failed to load using Vulkan, using OpenGL instead." Click OK. It is harmless.
- `Material.use_nodes = True` prints a DeprecationWarning (removal in Blender 6.0). It still works.
