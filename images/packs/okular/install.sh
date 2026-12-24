#!/bin/bash
# Okular: A document viewer that can highlight, annotate and fill PDF forms.
. /packs/lib.sh

apt_install okular

pack_done "$(apt_version okular)"
