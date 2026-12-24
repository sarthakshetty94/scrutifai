#!/bin/bash
# Spyder: A scientific Python editor with a variable explorer and plots.
. /packs/lib.sh

# PyQt5 is installed inside the environment: Spyder needs QtSvg and QtWebEngine.
# The versions are the ones the full image runs. PyQt5 5.15.12 with PyQtWebEngine 5.15.8 stops with a
# segmentation fault as soon as a window is asked for (seen 2026-12-23).
/opt/pyenv/bin/pip install --no-cache-dir spyder==6.1.9
/opt/pyenv/bin/pip install --no-cache-dir --ignore-installed pyqt5==5.15.11 pyqt5-sip==12.20.1 pyqt5-qt5==5.15.19 \
    pyqtwebengine==5.15.7 pyqtwebengine-qt5==5.15.19
chmod -R a+rX /opt/pyenv

pack_done
