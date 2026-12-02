<!--
SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
SPDX-License-Identifier: CC-BY-4.0
-->

# Local commentary

A small program for the commentator's own computer. It connects the commentator page to a production that works over **SRT**, such as vMix, an OB van or a hardware encoder:

```
production ──SRT──► ffmpeg ──► MediaMTX ──WebRTC──► commentator page   (program, 720p H.264 + Opus)
production ◄──SRT── ffmpeg ◄── MediaMTX ◄──WebRTC── commentator page   (commentary, AAC + optional webcam)
```

- **No administrator rights needed.** Everything stays in this folder and in `%LOCALAPPDATA%\OpenCommentary`.
- **No firewall rule needed in caller mode.** Every port it opens is on 127.0.0.1.

## Install: one program file (Windows, Linux)

The easiest way: one file with Node.js built in, no other setup. The commentator page offers it as a **Download** button (the commentary server builds and serves it, see `server/downloads.mjs`).

| System | File |
|---|---|
| Windows (x64) | `LocalCommentary-windows-x64.exe` |
| Linux (x64) | `local-commentary-linux-x64` |
| Linux (ARM64) | `local-commentary-linux-arm64` |

1. **Open the file once:**
   - **Windows:** double-click it. While it is unsigned, SmartScreen says *Windows protected your PC*: press *More info* → *Run anyway*.
   - **Linux:** `chmod +x local-commentary-linux-x64 && ./local-commentary-linux-x64`.
2. **It installs itself and starts.**
   - **One copy per user:** it copies itself to one fixed folder for this user:
     - Windows: `%LOCALAPPDATA%\OpenCommentary\app`
     - Linux: `~/.local/share/open-commentary/app`

     A newer file replaces an older install; an older file starts the newer install instead. The downloaded file can be deleted once Local commentary has stopped.
   - **Start link:** it registers the `opencommentary:` link, so the commentator page's **Start Local commentary** button works from then on.
   - **Tools:** it downloads MediaMTX into `bin\` next to itself (checksum checked).
     - Windows: if no ffmpeg is installed, it also downloads ffmpeg (about 200 MB).
     - Linux: install ffmpeg with the package manager: `sudo apt install ffmpeg`.
3. Keep its window open while you commentate.

**It closes by itself** about half a minute after you leave the desk, or after the producer stops the production. A commentator page that stays open (e.g. reloaded, on its setup screen) keeps it running. If the browser is closed without leaving, the session stops after a minute and Local commentary closes. The next **Start Local commentary** starts it again. Set `LOCAL_COMMENTARY_STAY=1` to keep it running.

`--version` prints the version. `--uninstall` removes the program and the link, and keeps the settings.

**Building the files** (on any computer, from the repo): `npm run local-commentary:package [-- windows-x64 linux-x64 linux-arm64]`. They land in `local-commentary/dist/` with `SHA256SUMS`, built with the Node.js version that runs the build. macOS is not built yet, because the file must be signed again on a Mac after it is built: use `install-macos.sh` there.

## Install with Node.js (Windows)

1. Node.js (LTS) is needed. Without admin rights, download the **Windows .zip** (not the .msi installer) from [nodejs.org](https://nodejs.org/en/download), unzip it and add the folder to your user PATH.
2. Run **`install-windows.cmd`** once. It:
   - downloads MediaMTX into `bin\` and checks its checksum
   - downloads ffmpeg too, unless one with SRT is already installed
   - registers the `opencommentary:` link for this user, so the commentator page can start Local commentary
3. Open your commentator link and press **Start Local commentary**. The browser asks once whether it may open it.

Or start it yourself with `start.cmd`. Keep its window open while you commentate; closing it stops everything.

## Install (macOS)

1. Install Node.js and ffmpeg: `brew install node ffmpeg`. Without Homebrew, Node's macOS `.tar.gz` unpacked into your home folder also works.
2. In Terminal: **`sh install-macos.sh`**. It:
   - downloads MediaMTX into `bin/`
   - makes `~/Applications/Local Commentary.app`, which handles the `opencommentary:` link
3. Press **Start Local commentary** on the commentator page. The first time, macOS asks whether *Local Commentary* may control Terminal: allow it. The helper then runs in a Terminal window.

Or start it yourself with `sh start.sh`.

## Install (Linux)

1. Install Node.js and ffmpeg with your package manager (e.g. `sudo apt install nodejs ffmpeg`; Node 20 or newer). Without root, unpack Node's Linux `.tar.xz` and a static ffmpeg build into your home folder.
2. **`sh install-linux.sh`**. It:
   - downloads MediaMTX into `bin/`
   - registers the `opencommentary:` link for your user (`~/.local/share/applications/opencommentary.desktop` and `xdg-mime`)
3. Press **Start Local commentary** on the commentator page. The helper opens in a terminal window.

Or start it yourself with `sh start.sh`.

## What it does

- **Program:** connects to the production's SRT output (caller, listener or rendezvous, with passphrase and StreamID). It accepts H.264 and H.265 and decodes on the GPU when it can, then re-encodes to 720p or 1080p H.264 without B-frames for the browser. Apple VideoToolbox (Mac), NVIDIA NVENC, Intel QSV and AMD AMF are used when present; otherwise x264. If the browser cannot decode what a hardware encoder makes, the page switches it to x264 by itself.
- **Commentary:** the page sends the commentator's mic (Opus) and optional webcam. These go out as AAC 48 kHz stereo (and H.264 720p25) in MPEG-TS over SRT, on the audio track the producer chose.
- **If an SRT link drops,** it reconnects every 2 s, and the page reconnects the picture by itself.
- **WebRTC on this computer's network** (when the production asks for it): `lan-webrtc.mjs` serves a player page on port 8950 (`LOCAL_COMMENTARY_LAN_PORT`), with the media relayed over TCP on 8951.
  - It is the browser's own stream (VP8 + Opus), so it is nearly instant. Good for an OBS Browser Source in the same network.
  - The address carries a random key per session. It is shown on the commentator page and the producer page, and stops working when the session ends.
  - Other computers can only reach it if Windows Firewall allows Node.js to accept connections (Windows asks the first time; allowing it needs admin rights on a managed computer).

## Settings

| Environment variable | Default | |
|---|---|---|
| `LOCAL_COMMENTARY_PORT` | 8930 | The page expects 8930. MediaMTX uses the next four ports, on 127.0.0.1 only |
| `FFMPEG_PATH`, `MEDIAMTX_PATH` | `bin\`, then PATH | |
| `LOCAL_COMMENTARY_ORIGINS` | | Extra sites allowed to use it, comma separated. Sites that started it with the `opencommentary:` link are remembered in `origins.json` |
| `LOCAL_COMMENTARY_ENCODER` | probe | `libx264`, `h264_videotoolbox`, `h264_nvenc`, `h264_qsv` or `h264_amf` |
| `LOCAL_COMMENTARY_DEBUG` | | `1` shows MediaMTX's debug log |

## Good to know

- **Use caller mode at the commentator's end**, with the production listening. Listener and rendezvous mode open a port to the network: Windows asks for a firewall rule, which needs admin rights, and they rarely work from behind a home router anyway.
- **Tested on Windows so far,** and the Linux x64 program file in WSL (Ubuntu): install, download and start, without media. The macOS installer, the Linux install scripts and VideoToolbox are written but not yet run on those systems.
- **Use Chrome or Edge.** Safari is unlikely to let an https page reach a program on the computer.
- **Only one commentator per computer at a time.** A new session takes over the old one.
- **Test without vMix:** `node test-source.mjs [--hevc]` sends 1080p50 bars with this computer's clock on `127.0.0.1:9000` and prints what arrives on `127.0.0.1:9001`.
- **Why WebRTC goes over TCP:** once a page has microphone permission, Chrome sends ICE from the network adapters' addresses, which cannot reach 127.0.0.1 over UDP. Over TCP on 127.0.0.1 they can, without any firewall rule. Over loopback TCP costs no extra delay.
