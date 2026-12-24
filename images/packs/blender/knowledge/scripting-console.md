# Blender 5.3: run a script inside the open window

Open Blender with the desktop_open_app tool, command `blender`. It starts in the Layout workspace. If a "Failed to load using Vulkan, using OpenGL instead" dialog shows, click OK.
At 1280 px wide the Scripting tab is off the right edge of the tab row.
Move the mouse over the 3D view and press Ctrl+Page Down repeatedly (11 times, with a short pause between presses) until the Scripting workspace shows.
The Python console is the panel at the lower left.

Write the script to /home/agent/scripts/step1.py, click in the console, and type one line:

```python
exec(open('/home/agent/scripts/step1.py').read())
```

Each script starts with `import bpy` (and `import math` if it needs it). `C` and `D` are shortcuts for `bpy.context` and `bpy.data` in the console only.
A new scene holds Cube, Light and Camera. Remove them first so they do not clutter the model:

```python
import bpy
bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete()
```

Do not call `bpy.ops.wm.read_factory_settings()` in a script. See known-failures.

Bonsai (BIM) is already enabled. Its panels are in the sidebar of the 3D view.
