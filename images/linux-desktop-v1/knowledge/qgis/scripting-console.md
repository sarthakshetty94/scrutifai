# QGIS 4.4: run a script inside the open window

Open QGIS with the desktop_open_app tool, command `qgis`. The window opens smaller than the screen. Click the maximize button in its title bar.

Open the Python console with Plugins > Python Console (Ctrl+Alt+P). It docks at the bottom.
Write the script to /home/agent/scripts/step1.py, click the input line at the bottom of the console, and type:

```python
exec(open('/home/agent/scripts/step1.py').read())
```

- Import what each script needs: `from qgis.core import QgsProject, QgsVectorLayer`. The console already has `iface` (the QGIS window) and `QgsProject`.
- Layers added with `QgsProject.instance().addMapLayer(layer)` show up in the Layers panel and on the map canvas at once.
- `print()` output goes to the console.
- Work in the project's own steps: load data, style it, label it, build the layout, export. Run each as a separate file.
