# Scribus 1.6.7: build a layout with a Python script

Scribus runs a Python script at start with `-py` and keeps its window open, so the user sees the result.
Checked on 1.6.7: the script below created the page and saved flyer.sla, with the Scribus window showing it.
Images: `scribus.createImage(x, y, w, h)` then `scribus.loadImage(path, frame)` (checked: a PNG loaded into the frame).

```python
import scribus
scribus.newDocument(scribus.PAPER_A4, (20, 20, 20, 20), scribus.PORTRAIT, 1,
                    scribus.UNIT_MILLIMETERS, scribus.PAGE_1, 0, 1)
t = scribus.createText(20, 20, 170, 40)          # x, y, width, height in the document unit
scribus.setText("Hello from a script", t)
scribus.setFontSize(28, t)
scribus.saveDocAs("/home/agent/output/flyer.sla")
```

Run it with the desktop_open_app tool, command `scribus -py /home/agent/scripts/flyer.py`.

In a Scribus that is already open, run a script file with Script > Execute Script...
PDF: `pdf = scribus.PDFfile(); pdf.file = "/home/agent/output/flyer.pdf"; pdf.save()` (checked: wrote flyer.pdf, 10 KB),
or File > Export > Save as PDF... in the window.
