# LibreCAD 2.2.1: save DXF and export PDF to /home/agent/output

## DXF
File > Save as... In the dialog the file type is "Drawing Exchange DXF 2007 (*.dxf)". Type the full path and press Enter:

```text
/home/agent/output/plan.dxf
```

Checked on 2.2.1: entities written for the command-file example were LWPOLYLINE, LINE, CIRCLE, ARC and DIMENSION.

## PDF
The File menu has Export with these entries: Export as CAM/plain SVG..., Export as PDF, Export as image.
The first time, Export as PDF only switches to Print Preview and prints "Please adjust scaling and positioning in print preview first".
The preview starts at a scale that fits the drawing on A4 (1:40.4762 for the example). Check the scale box in the toolbar, change it if you
want another scale (type it and press Enter), then choose File > Export > Export as PDF again, type the full path
(for example /home/agent/output/plan.pdf) and press Enter.

Checked: the PDF had the drawing inside the A4 page (`pdftoppm -png -r 60 plan.pdf out` made a PNG of it).
To look at the PDF, run `pdftoppm` as above and open the PNG, or open it in Chromium (`chromium file:///home/agent/output/plan.pdf`). `pdftotext` is available too.
