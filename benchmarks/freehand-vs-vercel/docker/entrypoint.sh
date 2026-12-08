#!/usr/bin/env bash
set -euo pipefail

# Start virtual framebuffer 1280x800x24 on DISPLAY=:99
Xvfb :99 -screen 0 1280x800x24 -ac +extension GLX +render -noreset >/tmp/xvfb.log 2>&1 &
for _ in $(seq 1 30); do
  if xdpyinfo -display :99 >/dev/null 2>&1; then
    break
  fi
  sleep 0.2
done

# Lightweight window manager
DISPLAY=:99 openbox >/tmp/openbox.log 2>&1 &

# Optional live desktop viewer (only reachable via host loopback / SSH tunnel)
x11vnc -display :99 -forever -shared -nopw -listen 127.0.0.1 -rfbport 5900 >/tmp/x11vnc.log 2>&1 &
websockify --web=/usr/share/novnc 6080 127.0.0.1:5900 >/tmp/novnc.log 2>&1 &

# Keep container alive until stopped by harness
exec tail -f /dev/null
