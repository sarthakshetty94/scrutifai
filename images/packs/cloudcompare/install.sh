#!/bin/bash
# CloudCompare: A viewer and editor for 3D point clouds and laser scans.
. /packs/lib.sh

apt_install cloudcompare

pack_done "$(apt_version cloudcompare)"
