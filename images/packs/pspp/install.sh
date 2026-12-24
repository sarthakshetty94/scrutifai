#!/bin/bash
# PSPP: A statistics program in the style of SPSS.
. /packs/lib.sh

apt_install pspp

pack_done "$(apt_version pspp)"
