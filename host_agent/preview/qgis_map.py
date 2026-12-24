"""QGIS, offscreen: a project (qgz, qgs) or a vector file (gpkg, shp, geojson) to an 800x600 map image.

QT_QPA_PLATFORM=offscreen python3 qgis_map.py <source> <png>

Every valid layer is drawn in the project's order, over the extent of all of them. The process ends with os._exit
right after saving: QGIS's own shutdown dumped core in the container.
"""

import os
import sys

from qgis.core import QgsApplication, QgsMapRendererParallelJob, QgsMapSettings, QgsProject, QgsRectangle, QgsVectorLayer
from qgis.PyQt.QtCore import QSize
from qgis.PyQt.QtGui import QColor

src, png = sys.argv[1], sys.argv[2]
app = QgsApplication([], False)
app.initQgis()
project = QgsProject.instance()
if src.lower().endswith((".qgz", ".qgs")):
    if not project.read(src):
        sys.exit("project did not open")
    layers = [layer for layer in project.layerTreeRoot().layerOrder() if layer.isValid()]
    crs = project.crs()
else:
    layers = []
    source = QgsVectorLayer(src, "source", "ogr")  # kept in a name: a temporary is freed before its provider is read
    for sub in source.dataProvider().subLayers() or [""]:
        name = sub.split("!!::!!")[1] if sub else ""
        layer = QgsVectorLayer(src + (f"|layername={name}" if name else ""), name or "layer", "ogr")
        if layer.isValid():
            layers.append(layer)
            project.addMapLayer(layer)
    crs = layers[0].crs() if layers else None
if not layers:
    sys.exit("no layer to draw")

settings = QgsMapSettings()
settings.setLayers(layers)
settings.setDestinationCrs(crs)
settings.setOutputSize(QSize(800, 600))
settings.setBackgroundColor(QColor("white"))
extent = QgsRectangle()
extent.setMinimal()
for layer in layers:
    extent.combineExtentWith(settings.layerExtentToOutputExtent(layer, layer.extent()))
extent.scale(1.05)
settings.setExtent(extent)
job = QgsMapRendererParallelJob(settings)
job.start()
job.waitForFinished()
ok = job.renderedImage().save(png, "PNG")
sys.stdout.flush()
os._exit(0 if ok else 1)
