# GIMP 3.2: build images with Script-Fu while the window is open

GIMP 3.2 has Script-Fu (Scheme) and Python 3 plug-ins (Python-Fu). The Script-Fu commands changed from GIMP 2.10: old scripts and
tutorials with `file-png-save-defaults` or the old `gimp-layer-new` argument order fail.

Write the expression to a file, then start GIMP with it through the desktop_open_app tool, command
`gimp --batch-interpreter=plug-in-script-fu-eval -b '(load "/home/agent/scripts/img.scm")'`.
The `--batch-interpreter` option is required: without it GIMP prints "No batch interpreter specified" and runs nothing.
Without `-i` the window stays open and the user sees the result.
/home/agent/scripts/img.scm:

```scheme
(let* ((img (car (gimp-image-new 400 200 RGB)))
       (layer (car (gimp-layer-new img "bg" 400 200 RGB-IMAGE 100 LAYER-MODE-NORMAL))))
  (gimp-image-insert-layer img layer 0 0)
  (gimp-context-set-foreground '(40 90 200))
  (gimp-drawable-fill layer FILL-FOREGROUND)
  (gimp-display-new img)
  (gimp-file-save RUN-NONINTERACTIVE img "/home/agent/output/g.png"))
```

Then desktop_wait_for with file `/home/agent/output/g.png`.

Checked on 3.2.8: the image opened in a GIMP window and the PNG was saved (400 x 200, pixel 40,90,200).
`gimp-display-new` is what shows the image. `gimp-file-save` takes (run-mode image path) and picks the format from the extension,
so use `.jpg`, `.webp` and so on the same way. It prints a harmless "Missing arg type: GimpExportOptions" warning.
`gimp-layer-new` now takes the name first: (image name width height type opacity mode).
`gimp-image-list` is now `gimp-get-images`.

In a GIMP that is already open, use Filters > Development > Script-Fu > Script-Fu Console and type or paste an expression into its
input line, for example `(load "/home/agent/scripts/img.scm")`.
Help > Procedure Browser lists every command with its arguments.

Python: `--batch-interpreter=python-fu-eval -b 'exec(open("/home/agent/scripts/img.py").read())'` runs a Python 3 script
(`import gi; gi.require_version('Gimp', '3.0'); from gi.repository import Gimp, Gio, Gegl`). It created and saved an image too,
but Script-Fu above is the checked path.

On the first start a "Welcome to GIMP 3.2.8" dialog opens over the window. Click Close.

For simple edits (resize, convert, crop) ImageMagick's `convert` in Bash is quicker; open the result in GIMP to show it.
