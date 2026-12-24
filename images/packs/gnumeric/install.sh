#!/bin/bash
# Gnumeric: A light, fast spreadsheet with accurate statistics functions.
. /packs/lib.sh

apt_install gnumeric

pack_done "$(apt_version gnumeric)"
