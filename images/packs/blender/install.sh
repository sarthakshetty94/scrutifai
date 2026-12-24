#!/bin/bash
# Blender: A full 3D suite for modelling, materials, animation and rendering.
. /packs/lib.sh

fetch blender tar dacb8264197a3f7fda6001285a5a506fc97ee943881261c2c3bd63c882f22e05 \
    https://download.blender.org/release/Blender5.3/blender-5.3.0-linux-x64.tar.xz
cat > /usr/local/bin/blender <<'SH'
#!/bin/sh
# The GPU path (Mesa d3d12) reports OpenGL 4.2; Blender needs 4.3 and runs fine with the override.
export MESA_GL_VERSION_OVERRIDE=4.3 MESA_GLSL_VERSION_OVERRIDE=430
exec /opt/blender/blender "$@"
SH
chmod 755 /usr/local/bin/blender
mkdir -p /usr/share/applications /usr/share/icons/hicolor/scalable/apps
cp /opt/blender/blender.desktop /usr/share/applications/
cp /opt/blender/blender.svg /usr/share/icons/hicolor/scalable/apps/
blender --background --version

pack_done
