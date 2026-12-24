#!/bin/bash
# Kdenlive: A video editor with a multi-track timeline, titles and effects.
. /packs/lib.sh

fetch kdenlive appimage 2c8322edfc86605e4c98a78a019310d9b4fc46bb8e94e6fe313dc7dd987e7671 \
    https://download.kde.org/stable/kdenlive/26.08/linux/kdenlive-26.08.3-x86_64.AppImage
launcher kdenlive /opt/kdenlive/AppRun
# Kdenlive stops at start without a D-Bus session bus. Apps started outside the XFCE session (the app launcher, the
# agent's terminal) have none, so its launcher starts one for it.
# Its AppImage also forces SDL audio to PulseAudio. The desktop has no sound server, so MLT's audio output fails and
# Kdenlive loops on "Could not create the video preview window", then crashes. SDL's dummy driver plays nothing.
sed -i 's/^SDL_AUDIODRIVER=pulseaudio$/SDL_AUDIODRIVER=dummy/' /opt/kdenlive/apprun-hooks/craft-runenv-hook.sh
grep -q '^SDL_AUDIODRIVER=dummy$' /opt/kdenlive/apprun-hooks/craft-runenv-hook.sh
cat > /usr/local/bin/kdenlive <<'SH'
#!/bin/sh
if [ -z "$DBUS_SESSION_BUS_ADDRESS" ]; then exec dbus-run-session -- /opt/kdenlive/AppRun "$@"; fi
exec /opt/kdenlive/AppRun "$@"
SH
chmod 755 /usr/local/bin/kdenlive
command -v dbus-run-session

pack_done
