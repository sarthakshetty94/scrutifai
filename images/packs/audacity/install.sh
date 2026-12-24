#!/bin/bash
# Audacity: An audio editor for recording, cutting and cleaning up sound.
. /packs/lib.sh

apt_install audacity

pack_done "$(apt_version audacity)"
