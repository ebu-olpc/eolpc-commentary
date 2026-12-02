<!--
SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
SPDX-License-Identifier: CC-BY-4.0
-->

# Commentary unit

A mini PC that is a ready commentator desk: screen, RØDECaster Pro II, Stream Deck, network. It boots straight into a full-screen Chrome with the commentator page; Local commentary and Companion run in the background.

First unit: **rcu01**, HP EliteDesk 805 G6 Mini (AMD Ryzen 3 PRO 4350GE, Radeon graphics, 8 GB), Ubuntu Server 24.04 LTS.

## Install a unit

Step by step, from a blank mini PC to a working unit: **[INSTALL.md](INSTALL.md)**. In short: Ubuntu Server 24.04 (no snaps), passwordless sudo for `rcu`, Companion (Bitfocus's installer), `sudo RCU_SERVER=https://… bash setup.sh` from this folder, reboot, then the Companion pack (`commentary-decks.companionconfig`) and the deck's rotation. `setup.sh` can be run again after changes; it rewrites its own files only.

## What `setup.sh` sets up

| Part | How |
|---|---|
| Kiosk | `rcu` logs in on tty1 by itself; `.bash_profile` runs `/usr/local/bin/rcu-kiosk`: `cage` + Google Chrome `--kiosk` (Wayland), restarted if it closes. The keyboard layout comes from `/etc/default/keyboard` (cage reads only `XKB_DEFAULT_*`, which the kiosk exports) |
| Start page | `/opt/rcu/start.html`: unit name and clock, *Waiting for the network…* until the server answers, then the server's start page (sign-in, producer key, paste a commentator link). Restart / Shut down while waiting. `/etc/rcu/start-url` overrides it |
| Chrome policies | `/etc/opt/chrome/policies/managed/rcu.json`: microphone, camera and local network access allowed for the server only; no sign-in, sync, translate, password manager |
| Audio | PipeWire + WirePlumber. RØDECaster Pro II in the *Pro Audio* profile: **RØDECaster Chat** (ALSA device 0, the default) and **RØDECaster Main** (device 1). With its USB 1 output in **multitrack, post-fader** mode, device 1 is 20 channels (`rodecaster_multitrack`, each source a stereo pair: 1–2 main mix, 3–4 mic 1, 5–6 mic 2) and two mono microphones are split from it, **RØDECaster Mic 1** and **Mic 2**, for a desk for two: a WirePlumber script (`/usr/share/wireplumber/scripts/rcu-rodecaster-mics.lua`) adds them only while the multitrack input is there. All the RØDECaster's devices run on one clock (`node.group`). **Elgato Wave XLR Pro:** Linux sees an 18-channel input (`wave_multichannel_in`: 1–2 XLR Mic 1, 3–4 XLR Mic 2, 5–6 USB In, 7–8 Line In, then the device's own mixes) and a 17-channel output (`wave_multichannel_out`: the inputs of the device's mixer, 1–2 System, 3–4 Music, 5–6 Browser, 7–8 Voice Chat, 9–10 SFX, …). A WirePlumber script (`rcu-wave.lua`) adds **Wave Mic 1 / Mic 2** (channels 1 and 3) and **Wave Headphone 1 / 2** (into the mixer's SFX and Voice Chat inputs) while the Wave is there. What reaches the Wave's headphone outputs is set in the device by Wave Link (see below). USB headsets and sound cards need nothing |
| Local commentary | User service `local-commentary` (linger: runs from boot), `LOCAL_COMMENTARY_ORIGINS` = the server, `STAY=1`. Before each start, `rcu-update-local-commentary` takes the server's version from `/download/local-commentary` when it differs |
| Video | Mesa VAAPI drivers (`vainfo`): H.264/HEVC decode, H.264 encode on the Radeon |
| Restart / Shut down | System service `rcu-agent` (`/opt/rcu/rcu-agent.py`, runs as `rcu`) on **127.0.0.1:8920**, for the server's pages and the start page only. The start page, the server's login page and the commentator setup screens show **Restart unit** / **Shut down unit** (press twice) when it answers; other computers never see them, and the live desk never shows them. A polkit rule (`/etc/polkit-1/rules.d/50-rcu-power.rules`) lets `rcu` reboot and power off, nothing else |
| Settings | `/etc/rcu/unit.env` (`RCU_SERVER`), time zone (default Europe/Helsinki) |

## Two commentators at one unit

On the RØDECaster: USB 1 output **multitrack, post-fader** (the faders and channel mutes still act), USB input *Standard* (*Expanded* needs RØDE's driver, which Linux has not). The producer makes a **Desk for two** link; on its setup screen the unit picks *RØDECaster Mic 1 / Mic 2* and *Chat / Main* by itself. Put each commentator's return in their own headphone mix on the RØDECaster: commentator 1 hears *USB Chat*, commentator 2 *USB Main*. The Stream Deck layout is picked on the commentator page (*Stream Deck (Companion)*), from the pack in [../companion](../companion/README.md#desk-for-two).

With an **Elgato Wave XLR Pro**: set it up once in **Wave Link** on a Windows or Mac computer; the Wave keeps the setup when it moves to the unit (Linux cannot change it). The **SFX** channel must reach only **Headphone 1**, and **Voice Chat** only **Headphone 2** (each in its own mix, each mix on one headphone output). For sidetone without delay, put XLR Mic 1 in Headphone 1's mix and XLR Mic 2 in Headphone 2's; for hearing each other, the partner's mic in each mix too. On the setup screen the unit picks *Wave Mic 1 / Mic 2* and *Wave Headphone 1 / 2* by itself. The page sets its own sidetone and *Hear <partner>* to 0 for a Wave, since the Wave does them. Checked on rcu01 on 2026-11-11: each headphone hears only its own channel, and the two microphones are fully separate.

With **two USB headsets** instead: each commentator picks their own on the setup screen and turns up *Own mic (sidetone)* and *Hear <partner>* if they want them (both start muted).

## Handy commands (as `rcu` over SSH)

```sh
systemctl --user status local-commentary        # Local commentary
journalctl --user -u local-commentary -f
pactl list short sinks; pactl list short sources # audio devices
sudo systemctl restart getty@tty1               # restart the kiosk
systemctl status rcu-agent                       # the Restart / Shut down agent
echo 'https://…' | sudo tee /etc/rcu/start-url  # open a link at boot instead of the start page
```

On the unit's keyboard, Ctrl+Alt+F2 gives a text login (the kiosk stays on tty1).

## Open

- Local commentary still encodes with libx264 on this AMD unit: add `h264_vaapi` to its encoders.
- Registered units (the producer assigns a show to a unit; no link to paste).
- Network test screen, TURN over 443 for strict firewalls, remote support (e.g. Tailscale), locking Companion's admin page to the unit.
