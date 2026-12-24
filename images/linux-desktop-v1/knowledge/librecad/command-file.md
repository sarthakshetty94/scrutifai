# LibreCAD 2.2.1: draw from a command file in the open window

LibreCAD has no scripting console. Its command line can read a text file of commands, so each step draws on screen as it loads.

Start LibreCAD with the desktop_open_app tool, command `librecad`. The Command field is hidden on a fresh start: choose Widgets > Dock Widgets > Cmd and it appears at the bottom right of the window.
If the window is taller than the screen, click maximize in its title bar.

Write a command file, for example /home/agent/scripts/walls.txt. One command or value per line:

```text
pl
0,0
6000,0
6000,4000
0,4000
close
kill
li
0,2000
6000,2000
kill
ci
3000,1000
3500,1000
kill
a
7000,250
250
270
90
kill
dh
0,0
6000,0
3000,-500
kill
rect
8000,0
8500,300
kill
za
```

Load it: click the small menu button at the right end of the Command field,
choose "Load command file", type the full path in the dialog, press Enter. The shapes appear as the file runs.

What each command did here:
- `pl` then points: polyline. `close` joins the last point to the first. `kill` ends the command.
- `li` then 2 points: line.
- `ci` then centre, then a point on the circle (so the radius is the distance between them).
- `a` then the centre, the radius, the start angle and the end angle in degrees (counter-clockwise, so 270 then 90 is the right half of a circle). Three points on the arc are not accepted.
- `dh` then 2 points, then where the dimension line sits: horizontal dimension. Then `kill`.
- `rect` then 2 opposite corners: rectangle (it is saved as a closed polyline).
- `za` zooms to show everything. Put it last so the user sees the whole drawing.

Coordinates are x,y in drawing units (millimetres if you chose Millimeter). Split big drawings into several files and load them one at a time.
