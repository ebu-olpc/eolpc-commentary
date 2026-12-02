#!/bin/sh
# SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
# SPDX-License-Identifier: Apache-2.0

# Sets up Local commentary for this Mac user. No administrator rights needed:
#   - downloads MediaMTX into bin/
#   - makes ~/Applications/Local Commentary.app, which handles the opencommentary: link,
#     so the commentator page can start Local commentary in a Terminal window
# Run: sh install-macos.sh
#
# macOS hands a link to an app as an Apple event, not as an argument, so a
# shell script cannot receive it. The app is a small AppleScript applet
# (osacompile, part of macOS) that opens Terminal with the helper. The first
# time, macOS asks whether "Local Commentary" may control Terminal: allow it.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)

command -v node >/dev/null 2>&1 || {
  echo "Node.js is needed: brew install node, or unpack the macOS .tar.gz from https://nodejs.org/en/download into your home folder and add its bin/ to PATH."
  exit 1
}
[ -x "$HERE/bin/mediamtx" ] || node "$HERE/fetch-tools.mjs"
command -v ffmpeg >/dev/null 2>&1 || [ -x "$HERE/bin/ffmpeg" ] || \
  echo "WARNING: ffmpeg not found. Install it with: brew install ffmpeg"
chmod +x "$HERE/start.sh"

APP="$HOME/Applications/Local Commentary.app"
mkdir -p "$HOME/Applications"
rm -rf "$APP"
TMP=$(mktemp -d)
SCRIPT="$TMP/local-commentary.applescript"
# The start script's path, escaped for an AppleScript string.
START=$(printf '%s' "$HERE/start.sh" | sed 's/\\/\\\\/g; s/"/\\"/g')
cat > "$SCRIPT" <<EOF
on run
	startHelper("")
end run

on open location theURL
	startHelper(theURL)
end open location

on startHelper(theURL)
	set cmd to "sh " & quoted form of "$START"
	if theURL is not "" then set cmd to cmd & " " & quoted form of theURL
	tell application "Terminal"
		activate
		do script cmd
	end tell
end startHelper
EOF
osacompile -o "$APP" "$SCRIPT"
rm -rf "$TMP"

PLIST="$APP/Contents/Info.plist"
plutil -replace CFBundleIdentifier -string io.opencommentary.local-commentary "$PLIST"
plutil -replace CFBundleURLTypes -json '[{"CFBundleURLName":"Local commentary","CFBundleURLSchemes":["opencommentary"]}]' "$PLIST"
# Changing Info.plist breaks the applet's signature; sign it again for this Mac only.
codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || true
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
"$LSREGISTER" -f "$APP"

echo
echo "Local commentary is installed ($APP)."
echo "The commentator page starts it when needed; you can also start it yourself with: sh $HERE/start.sh"
