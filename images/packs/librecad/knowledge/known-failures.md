# LibreCAD 2.2.1: known failures and what to do instead

- The Command field is not visible: turn it on with Widgets > Dock Widgets > Cmd. If the window is also taller than the screen, click the maximize button in its title bar.
- Export as PDF does nothing the first time and says to adjust scaling in print preview. Run it again from the preview. See export-and-save.
- Arc with `a`: centre, radius, start angle, end angle. Three points give "Not a valid expression".
- In the "Load command file" dialog type the full path, for example /home/agent/scripts/name.txt.
- To check a PDF in Bash use `pdftoppm -png -r 60 file.pdf out` (there is no Ghostscript). Chromium also opens PDFs.
- `reportlab` is not installed. For DXF drawings `ezdxf` is, see python-dxf.
