#!/bin/bash
# PDF Arranger: Merges, splits, rotates and reorders PDF pages.
. /packs/lib.sh

apt_install pdfarranger

pack_done "$(apt_version pdfarranger)"
