#!/bin/bash
# Fill the (tmpfs) home from the skeleton, start the virtual screen, the desktop and the VNC stream.
# With no arguments it then stays alive. With arguments (e.g. `bash /opt/desk/smoke.sh`) it runs them
# on the ready desktop and exits with their status.
set -e

cp -r /opt/desk/home-skel/. "$HOME/"

Xvfb :1 -screen 0 "$SCREEN_GEOMETRY" -ac -nolisten tcp &
for _ in $(seq 1 50); do xdpyinfo -display :1 >/dev/null 2>&1 && break; sleep 0.1; done

xset s off -dpms s noblank || true

dbus-launch --exit-with-session startxfce4 >/tmp/xfce.log 2>&1 &

x11vnc -display :1 -forever -shared -nopw ${SCRUTIFAI_LOCKED:+-viewonly} -rfbport 5900 -quiet -noxdamage -noxrecord >/tmp/x11vnc.log 2>&1 &

touch /tmp/desktop-ready

if [ "$#" -gt 0 ]; then
    "$@"
    exit $?
fi
wait -n
