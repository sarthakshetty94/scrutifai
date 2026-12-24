#!/bin/bash
# GTKWave: A viewer for digital simulation waveforms (VCD, FST).
. /packs/lib.sh

apt_install gtkwave

pack_done "$(apt_version gtkwave)"
