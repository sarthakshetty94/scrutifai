# QGIS 4.4: print layout with title, legend and scale bar, exported to PDF and PNG

Run after csv-layer-style-labels (it uses the layer named "cities"). Checked on QGIS 4.4.0: PDF, PNG and a .qgz project were written and the PNG showed
the four labelled circles, the title, the legend and a scale bar.

```python
from qgis.core import (QgsProject, QgsPrintLayout, QgsLayoutItemMap, QgsLayoutItemLabel, QgsLayoutItemLegend,
    QgsLayoutItemScaleBar, QgsLayoutPoint, QgsLayoutSize, QgsUnitTypes, QgsLayoutExporter, QgsRectangle)
from qgis.PyQt.QtGui import QFont

project = QgsProject.instance()
layer = project.mapLayersByName("cities")[0]
layout = QgsPrintLayout(project)
layout.initializeDefaults()            # A4 landscape, 297 x 210 mm
layout.setName("UK cities")
project.layoutManager().addLayout(layout)

m = QgsLayoutItemMap(layout)
layout.addLayoutItem(m)                # add the item to the layout first, then size it
m.attemptMove(QgsLayoutPoint(10, 25, QgsUnitTypes.LayoutMillimeters))
m.attemptResize(QgsLayoutSize(277, 175, QgsUnitTypes.LayoutMillimeters))
m.setLayers([layer])
m.setExtent(QgsRectangle(-11.7, 49, 5.7, 60))   # 17.4 x 11 degrees has the same shape as 277 x 175 mm

t = QgsLayoutItemLabel(layout)
t.setText("Largest UK cities")
t.setFont(QFont("DejaVu Sans", 20))
t.adjustSizeToText()
t.attemptMove(QgsLayoutPoint(10, 8, QgsUnitTypes.LayoutMillimeters))
layout.addLayoutItem(t)

lg = QgsLayoutItemLegend(layout)
lg.setLinkedMap(m)
lg.attemptMove(QgsLayoutPoint(12, 150, QgsUnitTypes.LayoutMillimeters))
layout.addLayoutItem(lg)

sb = QgsLayoutItemScaleBar(layout)
sb.setLinkedMap(m)
sb.setUnits(QgsUnitTypes.DistanceKilometers)
sb.setNumberOfSegments(2)
sb.setUnitsPerSegment(100)
sb.setStyle("Single Box")
sb.attemptMove(QgsLayoutPoint(200, 190, QgsUnitTypes.LayoutMillimeters))
layout.addLayoutItem(sb)

ex = QgsLayoutExporter(layout)
print(ex.exportToPdf("/home/agent/output/uk_cities_map.pdf", QgsLayoutExporter.PdfExportSettings()) == QgsLayoutExporter.Success)
print(ex.exportToImage("/home/agent/output/uk_cities_map.png", QgsLayoutExporter.ImageExportSettings()) == QgsLayoutExporter.Success)
print(project.write("/home/agent/output/uk_cities.qgz"))
```

- `setExtent` resizes the map item to match the extent's shape. If the extent is not the same shape as the item, the item changes size
  and the map ends up in the wrong place. Pick an extent with the same width to height ratio as the item, as above.
  In testing, an extent of 11 x 11 degrees for this item put the cities in the wrong place on the page.
- The PNG export may print "ERROR 6: The PNG driver does not support update access" from GDAL. The PNG is still written.
- `QgsLayoutItemLabel.setFont()` prints a DeprecationWarning on 4.4. It still sets the font.
- The legend of a single symbol layer shows one entry, the layer name. Use a categorized or graduated renderer for several entries.
