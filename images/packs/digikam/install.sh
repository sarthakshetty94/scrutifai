#!/bin/bash
# digiKam: A photo manager with tagging and editing.
. /packs/lib.sh

fetch digikam appimage bc95f6999b82612805fcc81d55e6a5c95aaa882acfca7f0bed87ec7840f7f37f \
    https://download.kde.org/stable/digikam/9.2.0/digiKam-9.2.0-Qt6-x86-64.appimage
launcher digikam /opt/digikam/AppRun

pack_done
