#!/bin/bash
# ngspice: A SPICE circuit simulator.
. /packs/lib.sh

apt_install_backports ngspice

pack_done "$(apt_version ngspice)"
