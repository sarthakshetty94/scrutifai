#!/bin/bash
# gretl: An econometrics and time-series statistics package.
. /packs/lib.sh

apt_install gretl

pack_done "$(apt_version gretl)"
