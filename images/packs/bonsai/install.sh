#!/bin/bash
# Bonsai (BIM in Blender): Building information modelling (BIM) with IFC files, inside Blender.
. /packs/lib.sh

fetch bonsai zip 1e1fc411fc1f8814f1118a0620db0c348bf91bab25cbdbd6cee419eca8032643 \
    https://github.com/IfcOpenShell/IfcOpenShell/releases/download/bonsai-0.9.0post1/bonsai_py313-0.9.0-post1-linux-x64.zip
# Bonsai goes into Blender's system extensions folder, on the read-only root. Blender unpacks an extension's wheels
# (native .so files and binaries) into <user extensions>/.local, which defaults to the home folder (noexec in a
# run), so BLENDER_USER_EXTENSIONS moves that folder to the root filesystem too: Blender's launcher sets it.
# Enabling Bonsai writes userpref.blend, which goes into the home skeleton through HOME.
export BLENDER_USER_EXTENSIONS=/opt/blender-extensions
grep -q BLENDER_USER_EXTENSIONS /usr/local/bin/blender \
    || sed -i 's#^exec /opt/blender/blender#export BLENDER_USER_EXTENSIONS=/opt/blender-extensions\n&#' /usr/local/bin/blender
grep -q '^export BLENDER_USER_EXTENSIONS=/opt/blender-extensions$' /usr/local/bin/blender
bv=$(ls -d /opt/blender/[0-9]* | head -n 1)
mkdir -p "$bv/extensions/system"
rm -rf "$bv/extensions/system/bonsai"
mv /opt/bonsai "$bv/extensions/system/bonsai"
mkdir -p "$BLENDER_USER_EXTENSIONS/user_default" "$BLENDER_USER_EXTENSIONS/blender_org"
HOME=$HOME_SKEL blender --background --factory-startup --python-exit-code 1 --python-expr \
    'import bpy; bpy.ops.preferences.addon_enable(module="bl_ext.system.bonsai"); bpy.ops.wm.save_userpref()'
test -f "$HOME_SKEL/.config/blender/$(basename "$bv")/config/userpref.blend"
sp="$BLENDER_USER_EXTENSIONS/.local/lib/python3.13/site-packages"
test -d "$sp/ifcopenshell"
# Bonsai sets the executable bit on its bundled binaries every time it registers. On a read-only root that chmod
# fails and Bonsai does not load, so the bits are set here and the chmod runs only when one is missing.
chmod a+x "$sp"/pyradiance/bin/* "$sp"/bonsai/libs/bin/*
python3 - "$sp" <<'PY'
import pathlib, sys
sp = pathlib.Path(sys.argv[1])
patches = [
    (sp / "bonsai/bim/module/light/__init__.py",
     "                    file.chmod(file.stat().st_mode | stat.S_IEXEC)\n",
     "                    if not file.stat().st_mode & stat.S_IEXEC:\n"
     "                        file.chmod(file.stat().st_mode | stat.S_IEXEC)\n"),
    (sp / "bonsai/tool/blender.py",
     "                            os.chmod(file_path, current_permissions | 0o100)\n",
     "                            if not current_permissions & 0o100:\n"
     "                                os.chmod(file_path, current_permissions | 0o100)\n"),
]
for path, old, new in patches:
    text = path.read_text()
    assert text.count(old) == 1, f"Bonsai patch target not found in {path}"
    path.write_text(text.replace(old, new))
PY
chmod -R a+rX "$BLENDER_USER_EXTENSIONS" "$bv/extensions"

pack_done
