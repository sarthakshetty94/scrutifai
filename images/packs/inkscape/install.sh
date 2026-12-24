#!/bin/bash
# Inkscape: A vector drawing program for logos, diagrams and SVG files.
. /packs/lib.sh

apt_install inkscape

pack_done "$(apt_version inkscape)"
