"""Blender, in the background: a 3D file to model.glb plus a still thumb.png.

blender --background --factory-startup --python blender_model.py -- <source> <dest folder>

A .blend is exported as it is and rendered from its own camera when it has one. An STL, OBJ or PLY mesh is
imported, exported, and rendered from a camera placed to frame everything. Renders use Workbench, which needs no GPU.
"""

import math
import sys

import bpy
from mathutils import Vector

src, out = sys.argv[sys.argv.index("--") + 1 :][:2]
glb = out + "/model.glb"
ext = src.rsplit(".", 1)[-1].lower()

camera = None
if ext == "blend":
    bpy.ops.wm.open_mainfile(filepath=src)
    bpy.ops.export_scene.gltf(filepath=glb, export_format="GLB", export_apply=True, export_cameras=False, export_lights=False)
    camera = bpy.context.scene.camera
else:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    {"stl": bpy.ops.wm.stl_import, "obj": bpy.ops.wm.obj_import, "ply": bpy.ops.wm.ply_import}[ext](filepath=src)
    bpy.ops.export_scene.gltf(filepath=glb, export_format="GLB")

scene = bpy.context.scene
if camera is None:
    points = [o.matrix_world @ Vector(c) for o in scene.objects if o.type == "MESH" for c in o.bound_box]
    if not points:
        sys.exit("no mesh to render")
    lo = Vector((min(p.x for p in points), min(p.y for p in points), min(p.z for p in points)))
    hi = Vector((max(p.x for p in points), max(p.y for p in points), max(p.z for p in points)))
    mid, radius = (lo + hi) / 2, max((hi - lo).length / 2, 1e-6)
    camera = bpy.data.objects.new("preview-camera", bpy.data.cameras.new("preview-camera"))
    scene.collection.objects.link(camera)
    distance = radius / math.tan(camera.data.angle / 2) * 1.1
    direction = Vector((1, -1, 0.8)).normalized()
    camera.location = mid + direction * distance
    camera.rotation_euler = (-direction).to_track_quat("-Z", "Y").to_euler()
    camera.data.clip_start = distance / 1000
    camera.data.clip_end = distance * 4

scene.camera = camera
scene.render.engine = "BLENDER_WORKBENCH"
scene.display.shading.light = "STUDIO"
scene.display.shading.color_type = "MATERIAL"
scene.render.film_transparent = False
scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = 800, 600, 100
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = out + "/thumb.png"
bpy.ops.render.render(write_still=True)
