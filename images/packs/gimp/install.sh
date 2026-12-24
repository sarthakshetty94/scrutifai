#!/bin/bash
# GIMP: An image editor for photo retouching, cut-outs and graphics.
. /packs/lib.sh

fetch gimp appimage 8b43dc23e58a1b66ace9dd6d4d5f7e8532f3398e6109f95a1ec0b6ad036aa250 \
    https://download.gimp.org/gimp/v3.2/linux/GIMP-3.2.8-x86_64.AppImage
launcher gimp /opt/gimp/AppRun
# The GIMP AppImage has no console launcher; `gimp -i` runs it without its window.
cat > /usr/local/bin/gimp-console <<'SH'
#!/bin/sh
exec /opt/gimp/AppRun -i "$@"
SH
chmod 755 /usr/local/bin/gimp-console

pack_done
