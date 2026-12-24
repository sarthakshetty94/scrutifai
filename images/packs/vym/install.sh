#!/bin/bash
# VYM: A mind-mapping tool (View Your Mind).
. /packs/lib.sh

apt_install vym

pack_done "$(apt_version vym)"
