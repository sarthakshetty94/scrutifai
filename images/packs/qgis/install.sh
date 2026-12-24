#!/bin/bash
# QGIS: A geographic information system for maps and spatial data.
. /packs/lib.sh

apt_key qgis-archive-keyring.gpg 73ad65737e591415d2f1984d48960fef625b6657f9d061d9f10b8c09cf271102 \
    https://download.qgis.org/downloads/qgis-archive-keyring.gpg
echo 'deb [signed-by=/etc/apt/keyrings/qgis-archive-keyring.gpg] https://qgis.org/debian trixie main' \
    > /etc/apt/sources.list.d/qgis.list
apt_install qgis python3-qgis
# QGIS's Debian package keeps its Python module in /usr/share/qgis/python, outside Python's path.
echo /usr/share/qgis/python > /usr/lib/python3/dist-packages/qgis.pth
/usr/bin/python3 -c "import qgis.core"
python3 -c "import qgis.core"

pack_done "$(apt_version qgis)"
