#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
# SPDX-License-Identifier: Apache-2.0

# Turns a fresh Ubuntu Server 24.04 (amd64) into a commentary unit:
#   - PipeWire audio (the RØDECaster's Main and Chat devices, and Mic 1 / Mic 2 split from its multitrack)
#   - a kiosk: the user logs in on tty1 by itself and cage runs Google Chrome full
#     screen on the unit's start page (unit/start.html), or on RCU_START_URL
#   - Chrome policies: microphone, camera and local helpers allowed for the server only
#   - Local commentary as a user service, always running and allowed for the server,
#     updated from the server's download at every start
#   - VAAPI video drivers for the AMD/Intel GPU
#   - the unit agent (unit/rcu-agent.py): Restart / Shut down buttons on the unit's own screen
# Companion is installed separately (Bitfocus's companion-pi installer, see unit/README.md).
#
#   sudo RCU_SERVER=https://… bash setup.sh        (run from the unit/ folder)
#
# Safe to run again: it rewrites its own files and leaves everything else alone.
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "Run with sudo." >&2; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
RCU_USER="${RCU_USER:-${SUDO_USER:-rcu}}"
RCU_SERVER="${RCU_SERVER:-}"
[ -n "$RCU_SERVER" ] || { echo "Set RCU_SERVER to your commentary server: sudo RCU_SERVER=https://<your-commentary-server> bash setup.sh" >&2; exit 1; }
RCU_SERVER="${RCU_SERVER%/}"
RCU_TIMEZONE="${RCU_TIMEZONE:-Europe/Helsinki}"
HOME_DIR="$(getent passwd "$RCU_USER" | cut -d: -f6)"
[ -n "$HOME_DIR" ] || { echo "No user $RCU_USER." >&2; exit 1; }
export DEBIAN_FRONTEND=noninteractive

echo "== Packages"
apt-get update -q
apt-get install -yq --no-install-recommends \
  pipewire pipewire-pulse pipewire-alsa wireplumber alsa-utils pulseaudio-utils \
  cage xwayland fonts-dejavu-core fonts-noto-core fonts-noto-color-emoji \
  mesa-va-drivers vainfo ffmpeg curl ca-certificates python3

if ! command -v google-chrome-stable >/dev/null; then
  echo "== Google Chrome (if missing)"
  tmp="$(mktemp -d)"
  curl -fsSL -o "$tmp/chrome.deb" https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
  apt-get install -yq "$tmp/chrome.deb"   # also adds Google's apt repository for updates
  rm -rf "$tmp"
fi

echo "== Unit settings (/etc/rcu)"
mkdir -p /etc/rcu /opt/rcu
cat > /etc/rcu/unit.env <<EOF
# Read by the kiosk and the Local commentary service. Change and reboot.
RCU_SERVER=$RCU_SERVER
LOCAL_COMMENTARY_ORIGINS=$RCU_SERVER
EOF
# The page the kiosk opens; empty = the unit's start page.
[ -f /etc/rcu/start-url ] || : > /etc/rcu/start-url
install -m 0644 "$HERE/start.html" /opt/rcu/start.html
timedatectl set-timezone "$RCU_TIMEZONE" || true

echo "== RØDECaster Pro II in PipeWire"
# Ubuntu's default profile shows its second USB device as a "digital (IEC958)" one, so only
# one of Chat and Main is usable at a time. Pro Audio shows both. Per the device's own
# interface names, ALSA device 0 is Chat and device 1 is Main. Chat is the default: it
# leaves out what comes back from the computer, so commentators hear no echo.
mkdir -p /etc/wireplumber/main.lua.d
cat > /etc/wireplumber/main.lua.d/51-rcu-rodecaster.lua <<'EOF'
table.insert(alsa_monitor.rules, {
  matches = { { { "device.name", "matches", "alsa_card.usb-R*DE_RODECaster_Pro_II*" } } },
  apply_properties = { ["device.profile"] = "pro-audio", ["device.description"] = "RØDECaster Pro II" },
})
for _, n in ipairs({
  { "alsa_output.usb-R*DE_RODECaster_Pro_II*pro-output-0*", "RØDECaster Chat (headphones)", 2000 },
  { "alsa_input.usb-R*DE_RODECaster_Pro_II*pro-input-0*", "RØDECaster Chat (mic)", 2000 },
  { "alsa_output.usb-R*DE_RODECaster_Pro_II*pro-output-1*", "RØDECaster Main (USB 1)", 1500 },
}) do
  table.insert(alsa_monitor.rules, {
    matches = { { { "node.name", "matches", n[1] } } },
    apply_properties = { ["node.description"] = n[2], ["node.nick"] = n[2], ["priority.session"] = n[3], ["priority.driver"] = n[3] },
  })
end
-- USB 1 Main in multitrack mode: 20 channels, each source a stereo pair (1–2 main mix, 3–4 mic 1,
-- 5–6 mic 2, …). The trailing * also matches a ".2" PipeWire adds after a power cycle. A fixed name, so the mic splits below find it whatever the unit's serial number;
-- a low priority, so nothing picks all 20 channels as its default microphone.
table.insert(alsa_monitor.rules, {
  matches = { { { "node.name", "matches", "alsa_input.usb-R*DE_RODECaster_Pro_II*pro-input-1*" } } },
  apply_properties = {
    ["node.name"] = "rodecaster_multitrack",
    ["node.description"] = "RØDECaster multitrack (USB 1)",
    ["node.nick"] = "RØDECaster multitrack",
    ["priority.session"] = 100,
    ["priority.driver"] = 100,
  },
})
-- One clock for the whole RØDECaster: its Chat, Main and multitrack devices share the USB clock
-- (all "api.alsa.2"), but as separate drivers PipeWire ran only some of them at a time, so one
-- commentator's headphones, microphone and commentary stalled into fragments. One group = one driver.
table.insert(alsa_monitor.rules, {
  matches = {
    { { "node.name", "matches", "alsa_*.usb-R*DE_RODECaster_Pro_II*" } },
    { { "node.name", "equals", "rodecaster_multitrack" } },
  },
  apply_properties = { ["node.group"] = "rodecaster" },
})
EOF

# One mono microphone per commentator, split from the multitrack: Mic 1 = channel 3, Mic 2 =
# channel 5 (AUX2, AUX4). Needs the RØDECaster's USB 1 output in multitrack mode, post-fader,
# so the faders and the channel mutes still act on what is sent. A WirePlumber script adds them
# only while the RØDECaster's multitrack input is there: without a RØDECaster (two USB headsets,
# another sound card) the microphone list has no RØDECaster Mic 1 / Mic 2 that are not real.
rm -f /etc/pipewire/pipewire.conf.d/52-rcu-rodecaster-mics.conf   # the fixed loopbacks before 2026-11-01
# Next to WirePlumber's own scripts: 0.4 does not look in /usr/local/share, and a script it
# cannot find stops WirePlumber from starting (no sound at all).
cat > /usr/share/wireplumber/scripts/rcu-rodecaster-mics.lua <<'EOF'
-- RØDECaster Mic 1 / Mic 2 for a desk for two (unit/setup.sh), split from the multitrack
-- input "rodecaster_multitrack" (51-rcu-rodecaster.lua), and only while it exists.
local MICS = { { n = 1, aux = "AUX2" }, { n = 2, aux = "AUX4" } }
local loopbacks = nil

local function loopback(m)
  local name = "RØDECaster Mic " .. m.n
  local args = Json.Object {
    ["node.description"] = name,
    ["capture.props"] = Json.Object {
      ["node.name"] = "rodecaster_mic" .. m.n .. "_in",
      ["audio.position"] = Json.Array { m.aux },
      ["stream.dont-remix"] = true,
      ["target.object"] = "rodecaster_multitrack",
      ["node.passive"] = true,
      -- Never fall back to another microphone while the RØDECaster goes away.
      ["node.dont-reconnect"] = true,
    },
    ["playback.props"] = Json.Object {
      ["node.name"] = "rodecaster_mic" .. m.n,
      ["node.description"] = name,
      ["media.class"] = "Audio/Source",
      ["audio.position"] = Json.Array { "MONO" },
    },
  }
  return LocalModule("libpipewire-module-loopback", args:get_data(), {})
end

rcu_multitrack_om = ObjectManager {
  Interest { type = "node", Constraint { "node.name", "equals", "rodecaster_multitrack", type = "pw-global" } },
}
rcu_multitrack_om:connect("object-added", function ()
  if loopbacks then return end
  Log.info("RØDECaster multitrack input: adding RØDECaster Mic 1 / Mic 2")
  loopbacks = { loopback(MICS[1]), loopback(MICS[2]) }
end)
rcu_multitrack_om:connect("object-removed", function ()
  Log.info("RØDECaster multitrack input gone: removing RØDECaster Mic 1 / Mic 2")
  loopbacks = nil -- dropping the modules unloads them
  collectgarbage()
end)
rcu_multitrack_om:activate()
EOF
cat > /etc/wireplumber/main.lua.d/52-rcu-rodecaster-mics.lua <<'EOF'
load_script("rcu-rodecaster-mics.lua")
EOF

echo "== Elgato Wave XLR Pro in PipeWire"
# A USB Audio 2.0 device with a mixer of its own. Linux sees one 18-channel input and one
# 17-channel output (channel names from the device itself):
#   input   1–2 XLR Mic 1, 3–4 XLR Mic 2, 5–6 USB In, 7–8 Line In, then the device's mixes
#           (Personal, Chat, Stream, Record, AUX Mix), two channels each
#   output  1–2 System, 3–4 Music, 5–6 Browser, 7–8 Voice Chat, 9–10 SFX, 11–12 Game,
#           13–14 Aux1, 15–16 Aux2, 17 Sample Recorder: the inputs of the device's mixer
# What reaches Headphone 1 and 2 is set in the device by Elgato's Wave Link (Windows/macOS) and
# kept there; Linux cannot change it. Fixed names for the two nodes, a low priority so nothing
# picks all the channels as its default, and one clock for both (as with the RØDECaster).
cat > /etc/wireplumber/main.lua.d/51-rcu-wave.lua <<'EOF'
for _, n in ipairs({
  { "alsa_input.usb-Elgato_Elgato_Wave_XLR_Pro*", "wave_multichannel_in", "Wave XLR Pro (all inputs)" },
  { "alsa_output.usb-Elgato_Elgato_Wave_XLR_Pro*", "wave_multichannel_out", "Wave XLR Pro (all mixer inputs)" },
}) do
  table.insert(alsa_monitor.rules, {
    matches = { { { "node.name", "matches", n[1] } } },
    apply_properties = {
      ["node.name"] = n[2],
      ["node.description"] = n[3],
      ["node.nick"] = n[3],
      ["priority.session"] = 100,
      ["priority.driver"] = 100,
      ["node.group"] = "wave",
    },
  })
end
EOF

# One mono microphone and one stereo headphone output per commentator, only while the Wave is
# there. Headphone 1 plays into the mixer's SFX input and Headphone 2 into Voice Chat: set the
# Wave up once in Wave Link so that SFX reaches only Headphone 1 and Voice Chat only Headphone 2
# (and, for sidetone without delay, XLR Mic 1 in Headphone 1's mix and XLR Mic 2 in Headphone 2's).
# To use other mixer inputs, change WAVE_HEADPHONES below.
cat > /usr/share/wireplumber/scripts/rcu-wave.lua <<'EOF'
-- Wave Mic 1 / 2 and Wave Headphone 1 / 2 for a desk for two (unit/setup.sh), split from the
-- Wave XLR Pro's multichannel input and output (51-rcu-wave.lua), each only while it exists.
local WAVE_MICS = { { n = 1, aux = "AUX0" }, { n = 2, aux = "AUX2" } }
local WAVE_HEADPHONES = { { n = 1, aux = { "AUX8", "AUX9" } }, { n = 2, aux = { "AUX6", "AUX7" } } }

local function mic(m)
  local name = "Wave Mic " .. m.n
  return LocalModule("libpipewire-module-loopback", Json.Object {
    ["node.description"] = name,
    ["capture.props"] = Json.Object {
      ["node.name"] = "wave_mic" .. m.n .. "_in",
      ["audio.position"] = Json.Array { m.aux },
      ["stream.dont-remix"] = true,
      ["target.object"] = "wave_multichannel_in",
      ["node.passive"] = true,
      ["node.dont-reconnect"] = true,
    },
    ["playback.props"] = Json.Object {
      ["node.name"] = "wave_mic" .. m.n,
      ["node.description"] = name,
      ["media.class"] = "Audio/Source",
      ["audio.position"] = Json.Array { "MONO" },
    },
  }:get_data(), {})
end

local function headphone(hp)
  local name = "Wave Headphone " .. hp.n
  return LocalModule("libpipewire-module-loopback", Json.Object {
    ["node.description"] = name,
    ["capture.props"] = Json.Object {
      ["node.name"] = "wave_headphone" .. hp.n,
      ["node.description"] = name,
      ["media.class"] = "Audio/Sink",
      ["audio.position"] = Json.Array { "FL", "FR" },
    },
    ["playback.props"] = Json.Object {
      ["node.name"] = "wave_headphone" .. hp.n .. "_out",
      ["audio.position"] = Json.Array { hp.aux[1], hp.aux[2] },
      ["stream.dont-remix"] = true,
      ["target.object"] = "wave_multichannel_out",
      ["node.passive"] = true,
      -- Never play into another device while the Wave goes away.
      ["node.dont-reconnect"] = true,
    },
  }:get_data(), {})
end

local function follow(node_name, make, what)
  local modules = nil
  local om = ObjectManager {
    Interest { type = "node", Constraint { "node.name", "equals", node_name, type = "pw-global" } },
  }
  om:connect("object-added", function ()
    if modules then return end
    Log.info("Wave XLR Pro " .. what .. ": adding them")
    modules = make()
  end)
  om:connect("object-removed", function ()
    Log.info("Wave XLR Pro " .. what .. " gone: removing them")
    modules = nil -- dropping the modules unloads them
    collectgarbage()
  end)
  om:activate()
  return om
end

rcu_wave_in_om = follow("wave_multichannel_in", function () return { mic(WAVE_MICS[1]), mic(WAVE_MICS[2]) } end, "microphones")
rcu_wave_out_om = follow("wave_multichannel_out", function () return { headphone(WAVE_HEADPHONES[1]), headphone(WAVE_HEADPHONES[2]) } end, "headphones")
EOF
cat > /etc/wireplumber/main.lua.d/52-rcu-wave.lua <<'EOF'
load_script("rcu-wave.lua")
EOF

echo "== Chrome policies"
mkdir -p /etc/opt/chrome/policies/managed
cat > /etc/opt/chrome/policies/managed/rcu.json <<EOF
{
  "AudioCaptureAllowedUrls": ["$RCU_SERVER"],
  "VideoCaptureAllowedUrls": ["$RCU_SERVER"],
  "LocalNetworkAccessAllowedForUrls": ["$RCU_SERVER"],
  "AutoplayAllowed": true,
  "DefaultBrowserSettingEnabled": false,
  "BrowserSignin": 0,
  "SyncDisabled": true,
  "PasswordManagerEnabled": false,
  "TranslateEnabled": false,
  "MetricsReportingEnabled": false,
  "PromotionalTabsEnabled": false,
  "HardwareAccelerationModeEnabled": true
}
EOF

echo "== Kiosk"
cat > /usr/local/bin/rcu-kiosk <<'EOF'
#!/usr/bin/env bash
# Chrome full screen in cage, started again if it closes or crashes.
set -a; . /etc/rcu/unit.env; set +a
# The keyboard layout: cage only reads XKB_DEFAULT_*, not the system's setting (US layout otherwise,
# so a Finnish keyboard's AltGr+2 gives no @). Change it with: sudo dpkg-reconfigure keyboard-configuration
if [ -r /etc/default/keyboard ]; then
  . /etc/default/keyboard
  export XKB_DEFAULT_MODEL="${XKBMODEL:-}" XKB_DEFAULT_LAYOUT="${XKBLAYOUT:-}" XKB_DEFAULT_VARIANT="${XKBVARIANT:-}" XKB_DEFAULT_OPTIONS="${XKBOPTIONS:-}"
fi
PROFILE="$HOME/.config/rcu-chrome"
while true; do
  url="$(head -n1 /etc/rcu/start-url 2>/dev/null | tr -d '[:space:]')"
  [ -n "$url" ] || url="file:///opt/rcu/start.html?server=$(printf %s "$RCU_SERVER" | sed 's/:/%3A/g; s#/#%2F#g')&unit=$(hostname)"
  # Chrome's "restore pages?" bubble after a crash makes no sense in a kiosk.
  sed -i 's/"exit_type":"Crashed"/"exit_type":"Normal"/' "$PROFILE/Default/Preferences" 2>/dev/null || true
  cage -d -s -- google-chrome-stable \
    --kiosk --no-first-run --noerrdialogs --disable-infobars --password-store=basic \
    --ozone-platform=wayland --enable-features=VaapiVideoDecoder,VaapiVideoDecodeLinuxGL \
    --autoplay-policy=no-user-gesture-required --check-for-update-interval=31536000 \
    --user-data-dir="$PROFILE" "$url" || true
  sleep 2
done
EOF
chmod 0755 /usr/local/bin/rcu-kiosk

# Log in on tty1 by itself; the login shell starts the kiosk there (other ttys stay normal).
mkdir -p /etc/systemd/system/getty@tty1.service.d
cat > /etc/systemd/system/getty@tty1.service.d/autologin.conf <<EOF
[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin $RCU_USER --noclear %I \$TERM
EOF
PROFILE_LINE='[ "$(tty)" = /dev/tty1 ] && [ -z "$WAYLAND_DISPLAY" ] && exec /usr/local/bin/rcu-kiosk'
touch "$HOME_DIR/.bash_profile"
grep -qxF "$PROFILE_LINE" "$HOME_DIR/.bash_profile" || {
  [ -f "$HOME_DIR/.profile" ] && ! grep -q '\.profile' "$HOME_DIR/.bash_profile" && echo '[ -f ~/.profile ] && . ~/.profile' >> "$HOME_DIR/.bash_profile"
  echo "$PROFILE_LINE" >> "$HOME_DIR/.bash_profile"
}
chown "$RCU_USER:" "$HOME_DIR/.bash_profile"
usermod -aG video,render,audio,input "$RCU_USER"

echo "== Local commentary service"
cat > /usr/local/bin/rcu-update-local-commentary <<'EOF'
#!/usr/bin/env bash
# Takes the server's Local commentary when its version differs from the installed one.
set -u
set -a; . /etc/rcu/unit.env; set +a
APP="$HOME/.local/share/open-commentary/app/local-commentary"
info="$(curl -fsS --max-time 10 "$RCU_SERVER/download/local-commentary")" || { echo "server not reachable; keeping what is installed"; exit 0; }
remote="$(printf %s "$info" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["version"] if d.get("state")=="ready" else "")')"
current="$("$APP" --version 2>/dev/null || true)"
[ -n "$remote" ] && [ "$remote" != "$current" ] || { echo "Local commentary ${current:-not installed} (server: ${remote:-not ready})"; exit 0; }
echo "Local commentary ${current:-not installed} → $remote"
mkdir -p "$(dirname "$APP")"
curl -fsS --max-time 600 -o "$APP.new" "$RCU_SERVER/download/local-commentary/local-commentary-linux-x64" &&
  chmod +x "$APP.new" && [ "$("$APP.new" --version)" = "$remote" ] && mv -f "$APP.new" "$APP"
rm -f "$APP.new"
EOF
chmod 0755 /usr/local/bin/rcu-update-local-commentary

UNIT_DIR="$HOME_DIR/.config/systemd/user"
mkdir -p "$UNIT_DIR"
cat > "$UNIT_DIR/local-commentary.service" <<'EOF'
[Unit]
Description=Local commentary (SRT <-> commentator page)
StartLimitIntervalSec=0

[Service]
EnvironmentFile=/etc/rcu/unit.env
Environment=LOCAL_COMMENTARY_STAY=1 LOCAL_COMMENTARY_NO_LINK=1
ExecStartPre=-/usr/local/bin/rcu-update-local-commentary
ExecStart=%h/.local/share/open-commentary/app/local-commentary
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
EOF
chown -R "$RCU_USER:" "$HOME_DIR/.config"
# User services (PipeWire, Local commentary) run from boot, before and without a login.
loginctl enable-linger "$RCU_USER"
uid="$(id -u "$RCU_USER")"
for _ in $(seq 20); do [ -S "/run/user/$uid/bus" ] && break; sleep 0.5; done
as_user() { sudo -u "$RCU_USER" XDG_RUNTIME_DIR="/run/user/$uid" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" "$@"; }
as_user systemctl --user daemon-reload
as_user systemctl --user enable --now pipewire.socket pipewire-pulse.socket wireplumber.service
# Forget profiles WirePlumber remembered before the RØDECaster rule existed, then apply it.
rm -rf "$HOME_DIR/.local/state/wireplumber"
as_user systemctl --user restart wireplumber.service
as_user systemctl --user enable local-commentary.service
as_user systemctl --user restart local-commentary.service

echo "== Unit agent (restart / shut down from the unit's screen)"
# Loopback only; answers the commentary server's pages and the start page, so the
# Restart / Shut down buttons appear on the unit and nowhere else.
install -m 0755 "$HERE/rcu-agent.py" /opt/rcu/rcu-agent.py
cat > /etc/systemd/system/rcu-agent.service <<EOF
[Unit]
Description=Commentary unit agent (restart / shut down from the unit's screen)
After=network.target

[Service]
User=$RCU_USER
EnvironmentFile=/etc/rcu/unit.env
ExecStart=/usr/bin/python3 /opt/rcu/rcu-agent.py
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF
# Only this user, only reboot and power-off, also with other sessions open (SSH).
mkdir -p /etc/polkit-1/rules.d
cat > /etc/polkit-1/rules.d/50-rcu-power.rules <<EOF
polkit.addRule(function (action, subject) {
  if (subject.user === "$RCU_USER" && /^org\.freedesktop\.login1\.(reboot|power-off)(-multiple-sessions|-ignore-inhibit)?$/.test(action.id)) {
    return polkit.Result.YES;
  }
});
EOF
systemctl daemon-reload
systemctl enable rcu-agent.service
systemctl restart rcu-agent.service

echo
echo "Done. Reboot to start the kiosk: sudo reboot"
echo "  Server:         $RCU_SERVER"
echo "  Start page:     /etc/rcu/start-url (empty = the unit's own start page)"
echo "  Local commentary: systemctl --user status local-commentary (as $RCU_USER)"
