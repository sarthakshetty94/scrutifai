#!/bin/bash
# LabPlot's AppImage (/opt/labplot) runs a binary named AppRun.wrapped, so its window class is "AppRun.wrapped" and its
# plain window name is "Project". The app launcher and the agent find windows by those, so this runs the same binary
# as AppRun does, under the name labplot (window class "labplot").
d=/opt/labplot
export APPDIR=$d
for hook in "$d"/apprun-hooks/*.sh; do . "$hook"; done
exec -a labplot "$d/AppRun.wrapped" "$@"
