#!/bin/bash
# LabPlot: Plots and analyses scientific data.
. /packs/lib.sh

fetch labplot appimage 1b700d60b3297a987022cfc532e413b8211ef917059a21155d8b5604f3012a82 \
    https://download.kde.org/stable/labplot/labplot-2.12.1-x86_64.AppImage
# LabPlot's AppImage runs a binary named AppRun.wrapped, so its window class is "AppRun.wrapped" and its plain
# window name is "Project". This launcher runs the same binary as AppRun does, under the name labplot.
install -m 755 "$PACK_DIR/labplot-launcher.sh" /usr/local/bin/labplot
install -m 755 "$PACK_DIR/labplot-launcher.sh" /usr/local/bin/labplot2

pack_done
