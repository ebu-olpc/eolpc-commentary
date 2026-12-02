#!/bin/sh
# SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
# SPDX-License-Identifier: Apache-2.0

# Sets up Local commentary for this Linux user. No root needed:
#   - downloads MediaMTX into bin/
#   - registers the opencommentary: link (a .desktop file in ~/.local/share/applications),
#     so the commentator page can start it in a terminal window
# Run: sh install-linux.sh
set -e
HERE=$(cd "$(dirname "$0")" && pwd)

command -v node >/dev/null 2>&1 || {
  echo "Node.js is needed: install it with your package manager, or unpack the Linux .tar.xz from https://nodejs.org/en/download into your home folder and add its bin/ to PATH."
  exit 1
}
[ -x "$HERE/bin/mediamtx" ] || node "$HERE/fetch-tools.mjs"
command -v ffmpeg >/dev/null 2>&1 || [ -x "$HERE/bin/ffmpeg" ] || \
  echo "WARNING: ffmpeg not found. Install it (e.g. sudo apt install ffmpeg) or put a static build in $HERE/bin/."
chmod +x "$HERE/start.sh"

APPS="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
mkdir -p "$APPS"
cat > "$APPS/opencommentary.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Local commentary
Comment=Connects the commentator page to an SRT production
Exec="$HERE/start.sh" %u
Terminal=true
NoDisplay=true
MimeType=x-scheme-handler/opencommentary;
EOF

if command -v xdg-mime >/dev/null 2>&1; then
  xdg-mime default opencommentary.desktop x-scheme-handler/opencommentary
else
  echo "WARNING: xdg-mime not found; the commentator page cannot start Local commentary. Start it with start.sh."
fi
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS" 2>/dev/null || true

echo
echo "Local commentary is installed. The commentator page starts it when needed;"
echo "you can also start it yourself with: sh $HERE/start.sh"
