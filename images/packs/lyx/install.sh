#!/bin/bash
# LyX: A document editor that writes LaTeX for you.
. /packs/lib.sh

apt_install_backports lyx

pack_done "$(apt_version lyx)"
