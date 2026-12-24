#!/bin/bash
# Dia: A diagram editor for flowcharts, UML and network diagrams.
. /packs/lib.sh

apt_install dia

pack_done "$(apt_version dia)"
