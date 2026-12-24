#!/bin/bash
# Godot: A game engine and editor for 2D and 3D games.
. /packs/lib.sh

# The project publishes a sha512 list. This sha256 was computed from the download on 2026-12-23, after its sha512
# matched the project's SHA512-SUMS.txt.
fetch godot zip df6cc1aa1dab73ae61bfe9607a4cbcd8e9d8312f1c2792bc7234c2c3bb3b8893 \
    https://github.com/godotengine/godot/releases/download/4.8-stable/Godot_v4.8-stable_linux.x86_64.zip
chmod 755 /opt/godot/Godot_v4.8-stable_linux.x86_64
# A computer's screen has no Vulkan, so the editor is started with its OpenGL renderer.
cat > /usr/local/bin/godot <<'SH'
#!/bin/sh
exec /opt/godot/Godot_v4.8-stable_linux.x86_64 --rendering-driver opengl3 "$@"
SH
chmod 755 /usr/local/bin/godot

pack_done
