#!/bin/bash
# Evince: A simple, quick viewer for PDF and other documents.
. /packs/lib.sh

apt_install evince

pack_done "$(apt_version evince)"
