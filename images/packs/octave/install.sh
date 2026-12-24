#!/bin/bash
# GNU Octave: A numerical computing language that runs most MATLAB scripts.
# fonts-freefont-otf: Octave hard-codes FreeSans.otf and every plot fails without it.
. /packs/lib.sh

apt_install octave octave-statistics fonts-freefont-otf

pack_done "$(apt_version octave)"
