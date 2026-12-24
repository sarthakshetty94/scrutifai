# QGIS 4.4: points from a CSV, sized by a number, with labels

Checked in the open QGIS 4.4.0 window (Python console) and with PyQGIS. 4 features loaded, circles sized by population, names labelled.

```python
from qgis.core import (QgsProject, QgsVectorLayer, QgsSymbol, QgsSymbolLayer, QgsProperty,
    QgsPalLayerSettings, QgsVectorLayerSimpleLabeling, QgsTextFormat, QgsSingleSymbolRenderer,
    QgsCoordinateReferenceSystem)
from qgis.PyQt.QtGui import QColor
import os

csv = "/home/agent/files/cities.csv"
os.makedirs("/home/agent/files", exist_ok=True)
open(csv, "w").write(
    "name,lat,lon,population\n"
    "London,51.5074,-0.1278,8982000\n"
    "Birmingham,52.4862,-1.8904,1144900\n"
    "Manchester,53.4808,-2.2426,552000\n"
    "Edinburgh,55.9533,-3.1883,527000\n")

uri = "file://%s?delimiter=,&xField=lon&yField=lat&crs=EPSG:4326" % csv
layer = QgsVectorLayer(uri, "cities", "delimitedtext")
print(layer.isValid(), layer.featureCount())      # True 4
QgsProject.instance().addMapLayer(layer)
QgsProject.instance().setCrs(QgsCoordinateReferenceSystem("EPSG:4326"))

# circle size follows population (3 to 14 mm)
sym = QgsSymbol.defaultSymbol(layer.geometryType())
sym.setColor(QColor("#d7301f"))
sym.symbolLayer(0).setDataDefinedProperty(
    QgsSymbolLayer.PropertySize,
    QgsProperty.fromExpression('scale_linear("population", 500000, 9000000, 3, 14)'))
layer.setRenderer(QgsSingleSymbolRenderer(sym))

# labels from the name field
s = QgsPalLayerSettings()
s.fieldName = "name"
fmt = QgsTextFormat()
fmt.setSize(9)
fmt.setColor(QColor("black"))
s.setFormat(fmt)
layer.setLabeling(QgsVectorLayerSimpleLabeling(s))
layer.setLabelsEnabled(True)
layer.triggerRepaint()
```

- The CSV URI names the columns for x and y with `xField` and `yField`. Check `layer.isValid()` before adding the layer.
