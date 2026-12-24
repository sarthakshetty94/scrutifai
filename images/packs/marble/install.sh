#!/bin/bash
# Marble: A virtual globe and world atlas.
. /packs/lib.sh

apt_install marble

pack_done "$(apt_version marble)"
