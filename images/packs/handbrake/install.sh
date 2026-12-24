#!/bin/bash
# HandBrake: Converts video files between formats.
. /packs/lib.sh

apt_install handbrake

pack_done "$(apt_version handbrake)"
