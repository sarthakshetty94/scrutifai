# QGIS 4.4: known failures and what to do instead

- A yellow bar "Open Sans font installation failed" shows at start. Ignore it.
- The QGIS window opens smaller than the screen. Click the maximize button in its title bar.
- A layout map whose extent has a different shape than the item moves and resizes. See print-layout-export.
- Command-line QGIS runs without a window are blocked. Use the Python console in the open window (see scripting-console).
- `numpy`, `scipy`, `matplotlib` and `PIL` are installed for Python. `pandas` and `openpyxl` are not.
