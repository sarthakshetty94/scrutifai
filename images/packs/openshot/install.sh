#!/bin/bash
# OpenShot: A simple video editor.
. /packs/lib.sh

fetch openshot appimage 662d0c3cec67ddc90df6a8b0c723c0aac0d3bddf0c3c467eff562e818bb8c72f \
    https://github.com/OpenShot/openshot-qt/releases/download/v4.1.1/OpenShot-v4.1.1-x86_64.AppImage
launcher openshot-qt /opt/openshot/AppRun

pack_done
