# FreeCAD 26.3: run a script inside the open window

Open FreeCAD with the desktop_open_app tool, command `freecad`. The Python console is hidden at first.
Show it with View > Panels > Python Console (or Ctrl+0, Toggle Bottom Panels). It docks at the bottom.
On the first start FreeCAD shows a Welcome page on the Start tab. Ignore it, it does not block the console.

Write the script to /home/agent/scripts/step1.py, click the console, and type one line:

```python
exec(open('/home/agent/scripts/step1.py').read())
```

Every script must start with its own imports, for example `import FreeCAD as App, Part, Sketcher`.
Objects the script creates appear in the tree and the 3D view as it runs.

After a step, frame the model so the user sees it. These two lines work from a script or the console:

```python
import FreeCADGui as Gui
Gui.activeDocument().activeView().viewIsometric()
Gui.SendMsgToActiveView("ViewFit")
```

You can also start FreeCAD with a script as its argument: desktop_open_app with command `freecad /home/agent/scripts/step1.py`.
The script runs inside the visible window once it has started.
Stdout of `print()` goes to the console, not to Bash.
