#!/bin/bash
# Graphviz: Draws graphs and diagrams from a text description (dot).
. /packs/lib.sh

apt_install graphviz

pack_done "$(apt_version graphviz)"
