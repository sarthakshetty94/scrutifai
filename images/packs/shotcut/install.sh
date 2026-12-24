#!/bin/bash
# Shotcut: A video editor.
. /packs/lib.sh

fetch shotcut tar 9b92e233b8ce672991908ccf07d0f7c69639dc4a4c1302f6097c288fa303eeb5 \
    https://github.com/mltframework/shotcut/releases/download/v26.11.15/shotcut-linux-x86_64-26.11.15.txz
launcher shotcut /opt/shotcut/shotcut

pack_done
