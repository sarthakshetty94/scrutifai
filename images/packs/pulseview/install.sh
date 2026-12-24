#!/bin/bash
# PulseView: A logic analyser and oscilloscope front end (sigrok).
. /packs/lib.sh

apt_install pulseview

pack_done "$(apt_version pulseview)"
