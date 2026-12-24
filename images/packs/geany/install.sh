#!/bin/bash
# Geany: A light code editor.
. /packs/lib.sh

apt_install geany

pack_done "$(apt_version geany)"
