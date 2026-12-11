<!--
SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
SPDX-License-Identifier: CC-BY-4.0
-->

# EOLPC Commentary

A remote commentary position for the **EBU Open Live Production Cloud (EOLPC)**, with talkback over **Eyevinn Open Intercom**. Both run as instances on Eyevinn Open Source Cloud (OSC).

It also works without EOLPC, with any production that sends and receives **SRT** (vMix, an OB van, a hardware encoder): see [Local SRT](#local-srt-vmix-ob-van-encoder), or with a remote **WebRTC gateway** (WHIP/WHEP, e.g. one that turns SMPTE 2110 into WebRTC): see [WebRTC gateway](#webrtc-gateway-whipwhep). The commentator page, intercom and Stream Deck work the same either way.

**Guides:**
- [Producer's guide](docs/GUIDE-PRODUCER.md): planning a show, sending links, the show itself, measuring delay.
- [Commentator's guide](docs/GUIDE-COMMENTATOR.md): joining, the desk, intercom, the Stream Deck, the commentary unit.
- [Installing a commentary unit](unit/INSTALL.md): from a blank mini PC to a ready desk ([unit/](unit/README.md) is the reference).

This README is the technical reference.

```
 Commentator browser                         Commentary server (Node)                 OSC
 ┌──────────────────────────────┐           ┌──────────────────────────┐
 │ mic ─► cough ─┬─► PGM send ──┼─WHIP────► │ /ol/*  (guest token)     ├──► eyevinn-open-live ──► Strom mixer
 │               └─► IC send ───┼─session─► │ /ic/*  (+ OSC SAT)       ├──► eyevinn-intercom-manager ──► SMB
 │ headphones ◄─ program-minus ◄┼─WHEP────  │ /api/<pos>/* + /ws       │◄── Bitfocus Companion (HTTP)
 │            ◄─ intercom      ◄┼─SMB─────  │ /producer-api/*          │
 │                              │           │ static web app           │
 └──────────────────────────────┘           └──────────────────────────┘
```

## How it uses EOLPC and Open Intercom

- **Program audio uses EOLPC guest calling.** The producer gives each commentator a *guest slot*: the `Whip` source assigned to a mixer input, with a `program-minus` return feed. The producer then creates an invite for that slot. The commentator page:
  - joins with the invite token
  - publishes its commentary mic to the slot's WHIP URL
  - plays the slot's WHEP return feed, which is program video plus program audio minus the commentator's own voice
  
  The page reports TALK, INTERCOM and COUGH to EOLPC as guest mute, so the operator sees it in Studio.
- **Talkback uses an Open Intercom line.** The page joins a line through intercom-manager's session API and sends a separate intercom mix of the mic. Symphony Media Bridge (SMB) forwards each speaker as its own stream and never returns your own voice, so the page sums the incoming streams in Web Audio.
- **Why a server is needed:**
  - On OSC, intercom-manager only accepts browser calls from its own origin.
  - Both services sit behind the OSC token gate.
  
  The server makes everything same-origin and swaps your OSC personal access token for 1-hour service access tokens. It only forwards an allowlist of routes, and each route checks who is calling (see below).
- **One server, many shows.** The server holds the list of planned productions and creates (or reuses) an EOLPC production and an Open Intercom production for each. It pairs one guest slot (`video_in_15`, `video_in_14`, … with a `program-minus` return, the same slots EOLPC Studio's "Guest Slots" uses) with one intercom line per commentator position. Media never passes through the server: browsers talk WebRTC to EOLPC and the intercom's media bridge directly.

## One server per platform

A commentary server works with **one** EOLPC and **one** Open Intercom: the ones in its settings (`EOLPC_URL`, `INTERCOM_URL`). Every production made on it is set up there, and its links lead there. To work on several platforms, run one server per platform: the same code and the same image, with different settings. Producers open the server of the platform the show runs on.

Ready-made settings per platform are in [config/](config/):

| File | Platform | Credentials to EOLPC / Open Intercom |
|---|---|---|
| [`osc.env.example`](config/osc.env.example) | EOLPC and Open Intercom on Eyevinn Open Source Cloud | an OSC personal access token (`OSC_PAT`) |
| [`scaleway.env.example`](config/scaleway.env.example) | a self-hosted EOLPC and Open Intercom, e.g. on Scaleway | a fixed API key or gateway header per service (see [Self-hosted EOLPC or Open Intercom](#self-hosted-eolpc-or-open-intercom)) |
| [`local.env.example`](config/local.env.example) | a workstation in your own network, or no EOLPC at all (Local SRT and WebRTC gateway only) | an API key if the workstation's EOLPC has one |

Copy one to `.env` (or to `config/<name>.env`, which git ignores too) and fill it in, or give its keys to the platform's own settings store (Web Runner: the parameter store). [`.env.example`](.env.example) explains every setting.

Each server keeps its **own production list**. Never point two servers at the same database (`PRODUCTIONS_DB_URL` with the same `PRODUCTIONS_DB_NAME`): both would set up and delete the same productions. Two servers on one computer need their own `PORT` and `DATA_DIR`.

## Productions

Shows are planned in advance on the producer page, behind the cog icon. A production has:
- a **name** (the name in EOLPC and Open Intercom) and the **broadcast start**
- **commentator positions** (1–4), the intercom line prefix and optionally the commentators' names
- **EOLPC content**, picked from EOLPC's own lists:
  - the incoming stream (required) and more sources
  - clips
  - graphics on downstream keyers (up to 4)
  - the number of picture-in-pictures (0–4; the layouts are drawn in Studio)

**Life cycle:**
```
 Planned ──(start − 24 h, or "Prepare now")──► Ready (not started)
    │                                              │
    │                     (start − 30 min if opted in, "Start now", or Studio)
    │                                              ▼
    │                                           Running ──(end time if set, or "Stop")──► Stopped
    │                                                                                       │
    └─────────────────── end (or start) + 7 days, if not running ─────────────────────────► deleted
```
The status shows on each tile: **Planned**, **Ready (not started)**, **Starting…**, **Running**, **Running · on air** while a commentator talks, and **Stopped**. Each position in the opened production shows its commentator: *not joined*, *joined*, *running* or *on air*.
- **Ready** means its EOLPC and Open Intercom productions exist, so links can be made and tested with new commentators. The lead time is set per production (default 24 h).
- **Starting** an EOLPC production is when it starts to cost. It is opt-in per production (**Start in EOLPC automatically**, default 30 minutes before the start), or done with **Start now** or in Studio. The automatic start happens once; moving the start time schedules it again.
- **Stopping** happens with **Stop** (on the manage page and in the opened production), or automatically at the optional **Broadcast ends** time. It stops the EOLPC production and sends every commentator page out of the desk, so a commentator who simply closes the browser no longer leaves anything running. **Start now** runs it again; a start made after the end time is not stopped again automatically. Changing the start or end time schedules the stop again.
- **A Local SRT or WebRTC gateway production** has nothing to start: it is **Running** while at least one commentator's Local commentary receives the program. Once stopped, its links refuse to join until **Start again**. (A WebRTC gateway production is running once a commentator's page receives the incoming stream.)
- **Setup is idempotent.** Sources and clips go on the lowest free mixer inputs, graphics on the lowest free DSK. Anything already in a reused production is kept, never replaced. EOLPC only takes changes while a production is inactive; anything it could not add is shown as a warning.
- **Existing productions.** Instead of *Create a new one with this name*, the form can pick an EOLPC production and/or an Open Intercom production that already exist (also for Local SRT, intercom only):
  - **EOLPC:** pick the input the commentators watch (the program), and for each position an existing guest slot or *Add a new guest slot* (placed on the highest free input). Its sources, graphics and layouts are left as they are. New guest slots can only be added while it is stopped.
  - **Intercom:** for each position, an existing line (e.g. a shared `commentary` line) or a new `<prefix><n>` line.
  - Positions keep their names (`commentator1`, …) for links and Companion, whichever line they talk on.
  - Once prepared, a production stays with the productions it was set up with; duplicate it to use others. **Stop** and **Start** act on the picked EOLPC production, so they affect everyone using it.
- **Editing a prepared production** runs the setup again, so added content and positions appear. It can no longer be renamed (unless both its productions were picked, not created by its name): duplicate it instead.
- **Duplicate** copies a production with the next free name (`jalkapallo_1018` → `jalkapallo_1019`) one day later, for a series of matches.
- **Deleting**, by hand or automatically `PRODUCTION_RETENTION_DAYS` (default 7) after the broadcast (its end time, if set), removes the production and the EOLPC and Open Intercom productions **it created**. Productions it only reused or picked are kept; from those, only the guest slots and lines **it added** are removed, and only while unchanged (a guest slot still at that input, a line still with that name). Nothing is deleted while its EOLPC production is active (a picked one: if guest slots were added to it). Its commentator links stop working.

**Where they are kept:** a CouchDB set by `PRODUCTIONS_DB_URL`, shared by every machine that points at it, for example an *Apache CouchDB* instance on OSC. The database (`commentary_productions` by default) is created on first use. Without a database, they are kept in `productions.json` next to `.env`. If the database is unreachable, the page shows the last list it read; editing needs the database.

## Local SRT (vMix, OB van, encoder)

Under **Program and commentary**, a production is either **EOLPC** or **Local SRT**. A Local SRT production has no EOLPC production: the server only creates its intercom production and lines, and there is nothing to activate. A server without `EOLPC_URL` only offers Local SRT.

```
 production ──SRT──► Local commentary ──WebRTC──► commentator page ──► headphones
 production ◄──SRT── (on the commentator's ◄──WebRTC── commentator page ◄── mic (+ webcam)
                      own computer)
 intercom, Companion: as with EOLPC
```

The producer fills in vMix's SRT fields: **Type** (Caller / Listener / Rendezvous), **Hostname**, **Port**, **Latency** (default 200 ms) and **StreamID**. **Advanced options** holds Passphrase, Key Length, Decoder delay and Audio track. The fields are set once for the incoming program and once per position for the outgoing commentary. The producer also picks:
- **Picture for the commentators:**
  - 720p, the default
  - 1080p
  - *As sent*: H.264 without B-frames, passed through without re-encoding
- **Commentator video:** audio only, or webcam (black while the camera is off)
- **Decoder delay** delays the commentator's picture and sound together (the browser's playout buffer, up to 4 s).
- **Audio track:** for the incoming program, the track the commentator hears; for the outgoing commentary, the track that carries it (earlier tracks are silent).

**Local commentary** ([local-commentary/](local-commentary/README.md)) runs on each commentator's computer and needs no administrator rights. It pulls the program over SRT and re-encodes it to H.264 for the browser, so H.265 sources work too, decoded on the GPU when it can. It uses a hardware encoder when there is one (Apple VideoToolbox, NVIDIA, Intel, AMD), otherwise x264. It runs on Windows, macOS and Linux (so far tested on Windows only). The commentary goes back as AAC (plus H.264 webcam) in MPEG-TS over SRT. Everything it opens listens on 127.0.0.1 only, so caller mode needs no firewall rule.

**WebRTC on the commentator's network (optional).**
- Tick *Also offer the commentary as WebRTC on the commentator's local network* in the production. Each commentator's Local commentary then also serves their commentary as a WebRTC player page on their own network, for an OBS Browser Source or a browser on another computer there.
- It is the browser's own stream, not re-encoded, so it is nearly instant.
- The address (`http://<their LAN address>:8950/?k=<key>`, one per network address) only exists once the commentator has joined. It appears on the producer page next to their position, and in their Connection details.
- Add `&clock=1` to show their computer's clock.
- It is reachable only inside that network. On Windows, Node.js must be allowed through the firewall for other computers to reach it.

**The commentator page** checks whether Local commentary is running and starts it with **Start Local commentary**. It must be installed once per computer: the page offers the program file for the visitor's system as a **Download** button with the steps (Windows and Linux; macOS still uses `install-macos.sh`). The server builds these files itself (`LOCAL_COMMENTARY_DOWNLOADS`, see `server/downloads.mjs`); on OSC that happens in the background after each start and takes a few minutes. Connection details show both SRT links (state, input codec and resolution, fps, reconnects) and the CPU load, and the page warns when the computer cannot keep up. **Show this computer's clock over the picture** helps measure the delay against a clock in the program.

**Measured on one computer** (test source → SRT 200 ms → Local commentary with NVENC → Edge): about 0.37 s from the source's clock to the page, with an H.265 1080p50 source.

## WebRTC gateway (WHIP/WHEP)

The third choice under **Program and commentary**. The production's signals come from a remote gateway that speaks WebRTC, for example a program that turns SMPTE 2110 into WebRTC: the WebRTC counterpart of the SRT streams. As with Local SRT, the server only creates the intercom production and lines, and there is nothing to activate.

```
 gateway ──WHEP──► commentator page ──► headphones      incoming stream (and optional PGM for the PiP)
 gateway ◄──WHIP── commentator page ◄── mic (+ webcam)   one WHIP address per position
 intercom, Companion: as with EOLPC
```

- **Nothing to install.** The commentator's browser connects straight to the gateway. The gateway decides which signals go into each stream.
- The producer fills in, each with an optional **bearer token**:
  - the **incoming stream**'s WHEP address (what the commentators watch and hear);
  - optionally, the **PGM**'s WHEP address (picture-in-picture, not heard);
  - a **commentary WHIP address per position**. A new position copies the previous address with the next number (`…/commentary/1` → `…/commentary/2`).
- Also: commentator video (audio only or webcam), **Decoder delay** (extra playout buffer, up to 4 s) and an optional **TURN server** for commentators on networks that block the gateway.
- Addresses must be `https://` (an https page cannot call plain http). `http://` is accepted only for `localhost` / `127.0.0.1`, for testing.
- Each leg reconnects by itself: after a gateway restart the page shows *reconnecting* and comes back without a rejoin. Connection details show each leg's state, its last error (wrong token, unreachable, no signal yet) and its reconnects.
- What the gateway must do (signalling, CORS, codecs, ICE, delay targets) is in **[docs/WEBRTC-GATEWAY.md](docs/WEBRTC-GATEWAY.md)**.
- **To try it without a gateway:** `npm run fake-gateway -- --token secret` runs a stand-in on this computer (MediaMTX, ffmpeg test streams with a clock and beeps, and the contract's signalling) and prints the addresses to fill in. Open the commentator link as `http://localhost:…`.

### The picture: picture-in-picture and fullscreen

Over the commentator's picture: **PiP** (key `P`) puts the program in a small window on top; click the PiP to move it to another corner. **Fullscreen** (key `F`, Esc to leave) fills the screen with the picture, the PiP and the clock. TALK, INTERCOM, COUGH and the Stream Deck keep working in fullscreen.

The big picture is meant for the **undelayed input**. With **Local SRT**, the producer gives two incoming SRT streams: the **incoming stream** (the big picture, and what the commentator hears) and, optionally, the **PGM** (*Also receive the PGM*): the production's program, shown in the PiP at 360p without sound. Without a PGM feed, and with EOLPC until its commentator preview (PR #542) is available, the big picture shows the program and the PiP repeats it.

### Measuring delay

Two tools on the commentator page, under **Connection details**, work with EOLPC and Local SRT alike:
- **Show this computer's clock over the picture.** Compare it with a clock in the program (for example a vMix clock title, or `test-source.mjs`) to see how late the program reaches the commentator.
- **Send a test tone instead of the microphone.** A 1 kHz beep on every 10th second of this computer's clock goes out instead of the mic, while TALK is on. With a camera, the camera is replaced at the same time by a test picture: the clock, flashing white on the same moments. Turn it off again to send the mic.
- **Time.** Replaces the camera (at a desk for two, commentator 1's) with a **QR code** and **Finnish time as HH:MM:SS:ms**, for the **video-latency Android app** (`video-latency/`): point the phone at the screen showing the commentary's picture (vMix, OBS, a multiviewer) and it shows the picture's delay. The QR carries the app's JSON (`{"type":"video-latency-test","timestamp":…,"synced":…,"seq":…,"mode":"ntp-matched"}`), drawn in the page for every frame (no outside QR service). The time is the commentary server's clock, synced with NTP to VTT MIKES (`time1/time2.mikes.fi`) or `fi.pool.ntp.org` (`NTP_SERVERS`); the picture says which, and in red when the server could not reach NTP. Needs a camera picture: join with *Send camera*.
  - The app sets its own clock from worldtimeapi.org / ipgeolocation.io, not from Finnish NTP, so its sync error (typically tens of ms) is part of what it shows.
- **Reading it at the other end: `/latency`** on the commentary server, opened on a phone (Android or iPhone, no install) at the vision mixer:
  - **Measure:** the back camera reads the Time picture's QR code wherever it is shown (vMix multiview, OBS, a monitor) and shows the **video delay**: the moment the camera captured the frame minus the time in the code, as median, min and max over the last 100 frames (each frame counted once). Everything the video passes through (encoders, relay servers, decoders) is in it.
  - Both ends use the server's clock (Finnish NTP time), each synced over `/time`; the page shows how well (± half the round trip).
  - **Calibrate** once at the mixer: open `/latency` → **Show time** on a screen next to the phone, point the phone at it, press *Calibrate*. That takes the phone's own camera and screen delay (often 50–150 ms) off later readings; it is remembered on the phone.
  - It reads the video-latency app's codes too (`timestamp` in ms or s).

To read the commentary's delay at the receiver:
- **With the measuring script** (Node.js on the receiving computer):
  ```bash
  node test-source.mjs --measure [--measure-video] --no-program --host 0.0.0.0 --commentary-port <port> \
    [--clock http://<commentary server>:8080]
  ```
  It times each beep (and flash) against the sender's clock.
  - `--clock` is needed when that computer's clock is not in sync (common when NTP is blocked). It takes the time from the commentary server's `/time` (Finnish NTP time when the server reaches it), the way NTP does.
  - The SRT port can only have one listener, so close OBS (or its source) while measuring.
- **By eye in OBS or any player:** open `http://<commentary server>:8080/clock` on the receiving computer next to the player showing the test picture, and take a screenshot. The clock page (synced to the server) minus the time in the picture is the delay.

**Measured on a LAN into an Ubuntu machine:** about 0.4 s for the sound and 0.5 s for the picture as they arrive. A player can add more:
- In OBS's Media Source, set *Network Buffering* to 0 MB (the default 2 MB added about a second here) and use hardware decoding.
- A software decoder that decodes several frames in parallel adds about half a second.

## Access

| Who | Credential | Can |
|---|---|---|
| Producer | sign-in (when configured, see below), or the producer key | plan productions, create commentator links |
| Commentator | the commentator link (an EOLPC invite + a commentator token, both expiring) | join their own EOLPC slot and the lines of **their own production's** intercom, receive Companion commands for their own position |
| Commentator's Companion | Companion token, issued with each link and shown on the commentator's page | send commands to, and read the state of, **that one position** of that production; it is not a link |
| Admin tools | bridge token | any position (add `&production=<name>`) |

- Every key comes from one instance secret, generated on first start and kept in `.instance-secret`. On start the server logs a ready-made producer link, `https://<app>/producer#key=…`. On OSC only members of your tenant can read the instance log.
- `PRODUCER_KEY`, `BRIDGE_TOKEN` and `INSTANCE_SECRET` override this.
- Commentator links are the temporary share links: they expire after the time the producer picks (1–168 h; by default until 6 h after the broadcast start), and stop working when their production is deleted. The tokens sit in the URL fragment, so they never reach server or proxy logs.
- Changing the instance secret invalidates all links and keys, and ends every producer sign-in.

### Producer sign-in (optional)

Producers can sign in with any OpenID Connect provider: Google Workspace, Microsoft Entra ID, Okta, Keycloak, Auth0 and others. Only the producer page needs it. Commentator links and Companion tokens work as before, without signing in.

1. **Register an OAuth client** (type *Web application*) with your provider:
   - Redirect URI: `https://<app>/auth/callback`, plus `http://localhost:8080/auth/callback` for local testing.
   - Scopes: `openid email profile`.
   - Google: in a Google Cloud project of your Workspace organisation, with the consent screen's user type **Internal**, so only your organisation's accounts can sign in at all.
2. **Set:**

   | Setting | Example |
   |---|---|
   | `OIDC_ISSUER` | `https://accounts.google.com`, or `https://login.microsoftonline.com/<tenant-id>/v2.0` |
   | `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | from step 1 (the secret as a secret) |
   | `OIDC_NAME` | `Google` (the button says "Sign in with Google") |
   | `PRODUCER_EMAILS` | `@example.com` for a whole domain, and/or single addresses, comma separated |
   | `PRODUCER_SESSION_UNTIL`, `PRODUCER_TIMEZONE` | `04:00` and `Europe/Helsinki`: a sign-in lasts until the next 04:00 local time (at least an hour) |

How it works:
- The producer page shows **Sign in with …**. After signing in, the browser keeps a session cookie (HttpOnly) until the cut-off time. The allowlist is checked again on every request.
- The server checks the ID token's issuer, audience, expiry and nonce, and that the email is verified and on `PRODUCER_EMAILS`. It uses PKCE and needs no extra packages.
- The producer key keeps working as the **emergency key**, under "Use the producer key instead". Keep it to yourself.
- The log records who made each change: `[producer] anna@example.com: POST /producer-api/commentator-token`.
- Open the app at the address registered as redirect URI (e.g. `localhost`, not `127.0.0.1`), otherwise the sign-in cookie does not match.

## Audio routing (Web Audio, 48 kHz)

| State | To EOLPC (on air) | To intercom | Program in headphones |
|---|---|---|---|
| **TALK** | mic | – | full level |
| **INTERCOM** | – | mic | ducked (default −15 dB) |
| **OFF** (TALK toggled off; the state at join) | – | – | full level |
| **COUGH** (on top of either) | – | – | unchanged |

- Browser echo cancellation, AGC and noise suppression are turned off, so commentators must wear closed headphones.
- Opus is sent mono at 128 kb/s with in-band FEC and without DTX.
- You can set sidetone (hearing your own mic), the return levels and the duck depth on the page (**Audio**), and the producer can set them from **Control**.
- The air feed (not intercom, not the headphones) goes through an **80 Hz low cut** and a **peak limiter** (−3 dBFS threshold, 20:1, ceiling about −2 dBFS, 6 ms look-ahead), both on by default and switchable in Audio and Control. Sound below the threshold passes at unity: Web Audio's automatic make-up gain is trimmed off (`LIMITER_TRIM_DB`, measured in Edge).
- The first time a commentator joins with a given microphone and headphones, the page sets sidetone and *Hear partner* for them: 0 for a RØDECaster or Elgato Wave (the mixer does both), 25 % / 80 % for anything else (`src/devices.ts`).

## Controls

**Stream Deck:** ready-made Companion pages for the Stream Deck XL, Stream Deck + and Stream Deck + XL (and for a desk for two, below) are in [companion/](companion/README.md). They use Companion's own *Eyevinn: Open Intercom* module: the commentator page connects to it, so the keys show line names, mic and speaker state and who is speaking, with no URLs or tokens. The mapping is call 1 = PROGRAM, call 2 = INTERCOM, calls 3–8 = the lines, global mute = COUGH. Knobs set the level of each channel and press for LISTEN. The HTTP URLs below remain as the alternative.

| Action | Keyboard | Companion HTTP (`GET` or `POST`) |
|---|---|---|
| Toggle TALK (on/off air) | F1 | `/api/<pos>/talk/toggle` |
| Go on air / off air | – | `/api/<pos>/mode/talk`, `/api/<pos>/mode/off` |
| INTERCOM to the lines with TALK selected, while held | hold F2 or F3 | `/api/<pos>/talkback/down` on press, `…/up` on release |
| Join / leave a line (TALK, orange; red while talking) | 1–9 (lines in order) | `/api/<pos>/line/<lineId>/talk` |
| Hear a line (LISTEN, green), joined or not | Shift + 1–9 | `/api/<pos>/line/<lineId>/listen` |
| Talk on one line directly, whatever is selected | – | `/api/<pos>/line/<lineId>/toggle`, or `…/down` and `…/up` |
| Cough (mic cut) while held | hold Space or F4 | `/api/<pos>/cough/down` on press, `…/up` on release |
| Button feedback | – | `/api/<pos>/state` (JSON), `/api/<pos>/state/onAir`, `…/state/intercom`, `…/state/mode`, `…/state/cough`, `…/state/talkLines`, `…/state/armedLines`, `…/state/listenLines` |

INTERCOM and COUGH are **momentary only**, on screen, keyboard and Stream Deck alike: they act while held and never latch (the old `intercom/toggle`, `mode/intercom`, `mode/toggle` and `cough/toggle` commands are gone). While either is held, a latched TALK / ON AIR button is shown **dimmed** (off air for now); letting go puts you back on air.

**Intercom lines.** Every Open Intercom line is a party line: everyone on it hears everyone talking on it. The page shows all lines of the show's intercom production (up to 9) with who is on each, and follows lines being added or removed. Everything works on screen, so a commentator with only a USB headset needs no Stream Deck.
- **TALK** on a line: grey → orange **joins** the line, and LISTEN goes on too. **INTERCOM** (button, F2 or F3) talks to all joined lines, which turn red while you talk. Orange → grey **leaves** the line.
- **LISTEN** (grey → green) plays a line in your headphones. On a line you have not joined, it connects as a listener only, shown to the others as "*name* (listening)". Turning LISTEN off on a joined line also stops talking to it: you never talk to a line you don’t hear. Talking to a line directly turns LISTEN on.
- At join, your own line is joined.
- To talk to commentator 2 only: TALK on their line, leave your own (or leave it joined if your partner may hear), then INTERCOM. Everyone on their line hears you.
- The page only connects to lines in use, which keeps it well inside intercom-manager's session limit.

Notes:
- Add `?token=<Companion token>`. The commentator's page lists its own URLs with the token included, under **Stream Deck (Companion)**; the producer page shows them with each new link.
- The token changes with every link. Keep it in one Companion custom variable (e.g. `$(custom:ct)`) and use it in every button's URL, so a new show only means pasting a new token.
- In Companion, use the **Generic: HTTP Requests** module. Use press and release actions for the hold buttons, and poll `state/onAir` for tally colours.
- Companion runs on the commentator's own computer and calls the server over HTTPS; the server passes the command to that commentator's page.
- USB foot pedals that send keystrokes work through the keyboard map.

### Desk for two (two commentators at one computer)

For a commentary unit with two commentators on one sound card (RØDECaster, a two-input interface): the producer makes a **Desk for two** link in the opened production (two positions; EOLPC, Local SRT or WebRTC gateway). One page, one picture:
- Commentator 1 on the left and commentator 2 on the right, each with their own **microphone and headphones** (picked on the setup screen; on a unit *RØDECaster Mic 1 / Mic 2* and *Chat / Main* are picked by themselves), **ON AIR, INTERCOM, COUGH**, intercom lines and position in the production.
- **EOLPC:** each is a guest of their own and hears the program minus themselves. **Local SRT:** one Local commentary session (0.4.0 or newer) takes the program once and sends each commentary to its own SRT output. **WebRTC gateway:** the page plays the incoming stream (and the PGM) once for both, and sends each commentary to its own position's WHIP address.
- **Camera:** *Send camera* and a camera picker for commentator 1 (a unit has one camera); commentator 2 sends black when the production expects a picture. Local SRT and WebRTC gateway: only when the production sends webcam video.
- **Levels in the page:** microphone, program and intercom per commentator, for sound cards without faders. The single-person page has the microphone level too (*Levels*).
- **Own mic (sidetone)** and **Hear <the other commentator>** per commentator, both **off by default**: a RØDECaster mixes both itself, but with two separate USB headsets each commentator needs them from the page. Hearing the other follows their COUGH. Set on the screen only, not on the Stream Deck.
- **Stream Deck:** the Open Intercom module twice in Companion, one connection per commentator (ports 12345 and 12346). Each commentator's half of the deck shows ON AIR, COUGH, INTERCOM and the lines they listen to, three per page ([companion/](companion/README.md#desk-for-two)), so the deck needs no setup per show.
- The producer page shows both positions (joined, running, on air) as with two links.

## Run it locally

```bash
./start-local.sh            # Windows: start-local.cmd
```

The first run asks where your EOLPC and Open Intercom instances are, for your OSC token, and optionally for a production database and producer sign-in. For each secret it recommends a secret manager (see [Secrets](#secrets)). It saves them to `.env` (never committed), checks the connections, builds the app and starts it.
- `./start-local.sh --setup` changes the settings.
- `./start-local.sh --check` only tests the connections.

Open the producer link printed in the log, or `http://localhost:8080/producer` with your `PRODUCER_KEY`, and add a production behind the cog. For development, run `npm run dev` (Vite on port 5173) alongside the server.

With Docker: `docker build -t eolpc-commentary . && docker run --env-file .env -p 8080:8080 eolpc-commentary`.

### Secrets

For each secret (OSC token, database password, OAuth client secret) the setup recommends a secret manager. Then only a reference is saved in `.env`, as `<SETTING>_FROM`, and the value is fetched every time the server starts:

| Reference | Fetches |
|---|---|
| `scw:<secret-id>[@<region>]` | the latest enabled version from Scaleway Secret Manager, with the `scw` CLI and its login (`scw init`) |
| `file:<path>` | a file's contents: Docker or Kubernetes secrets, systemd credentials, or any manager that mounts files |
| `cmd:<command>` | what a command prints, for any other manager, e.g. `cmd:op read op://ops/commentary/password` or `cmd:vault kv get -field=password secret/commentary` |

If you choose not to use a secret manager, the setup asks for the value and saves it in `.env`. For the database password it suggests a strong generated one. Settings that take `_FROM`: `OSC_PAT`, `PRODUCTIONS_DB_PASSWORD`, `OIDC_CLIENT_SECRET`, `INSTANCE_SECRET`, `PRODUCER_KEY`, `BRIDGE_TOKEN`, `EOLPC_API_KEY`, `INTERCOM_API_KEY`, `EOLPC_AUTH_HEADER`, `INTERCOM_AUTH_HEADER`. The server refuses to start if a reference can't be fetched or is empty.

### Self-hosted EOLPC or Open Intercom

Outside OSC there is no OSC token. Instead, give the server a fixed credential per upstream; it is then sent instead of an OSC token (and `OSC_PAT` can stay empty):

- `EOLPC_API_KEY` / `INTERCOM_API_KEY`: sent as `Authorization: Bearer <key>` (for Open Live, its `API_KEY`).
- `EOLPC_AUTH_HEADER` / `INTERCOM_AUTH_HEADER`: `Header-Name: value`, one extra header, for a gateway in front of the service that admits callers by a shared-secret header.

Guest routes still pass the commentator's invite token through unchanged, without the key or header. A gateway that also demands its header on `/api/v1/guests/*` would therefore turn commentators away. `npm run check` tests the credentials.

### Tests

```bash
npm test               # control logic, SRT settings + server end-to-end, file store
npm run test:couchdb   # also against a throwaway database in the CouchDB from .env
npm run build && npm run test:local-srt [-- --hevc]   # Local SRT in a real browser
npm run build && npm run test:webrtc-gateway          # WebRTC gateway in a real browser
npm run build && npm run test:duo                     # desk for two (Local SRT) in a real browser
```
- The end-to-end test starts the real server against fake EOLPC and intercom-manager servers. Nothing reaches the real services, and its data goes to a temporary folder (`DATA_DIR`).
- `test:couchdb` creates a database named `commentary_productions_test_<pid>` and deletes it afterwards.
- `test:local-srt` runs the whole Local SRT chain on this computer:
  - the server without EOLPC, with a fake intercom
  - Local commentary and the test source
  - headless Edge or Chrome with a fake mic and camera

  It plans a production, opens the link, joins, and checks that the page plays the program and that the commentary reaches the test source. It saves a screenshot with both clocks. It needs ffmpeg with SRT and `node local-commentary/fetch-tools.mjs`.
- `test:duo` runs a desk for two with Local SRT: both commentaries must reach their own SRT receiver, and a stand-in for Companion's Open Intercom module presses keys that must reach the right commentator only (ON AIR, COUGH while held, mic level). It also checks the producer list (both running, one on air) and that leaving stops the session.
- `test:webrtc-gateway` does the same for a WebRTC gateway production against the stand-in gateway (`test/fake-gateway.mjs`, on another port with a bearer token, so CORS and the token are exercised). It checks the incoming stream (picture and sound) and the PGM, that the test tone reaches the gateway within 1 s, the chip and the producer list, that every leg comes back by itself after the gateway restarts, and that leaving ends the sessions at the gateway. It needs ffmpeg (libx264, libopus) and MediaMTX (`node local-commentary/fetch-tools.mjs`).

## Deploy on Eyevinn Open Source Cloud (Web Runner)

One Web Runner instance serves all shows: producers plan them on its producer page, and commentators open their links on their own computers with their own audio interface and Stream Deck.

1. **Create a parameter store** (an *App Config Service* instance) with:

   | Key | Value |
   |---|---|
   | `EOLPC_URL` | your EOLPC backend URL (the `eyevinn-open-live` instance, not Studio) |
   | `INTERCOM_URL` | your intercom-manager URL |
   | `OSC_PAT` | a long-lived OSC personal access token (secret) |
   | `INSTANCE_SECRET` | any long random string (secret); keeps links and keys valid across restarts and rebuilds |
   | `PRODUCTIONS_DB_URL`, `PRODUCTIONS_DB_USER`, `PRODUCTIONS_DB_PASSWORD` | the production database (password as a secret). Needed on Web Runner: its local files do not survive a restart |
   | `PRODUCTION_RETENTION_DAYS` | optional, default 7 |
   | `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_NAME`, `PRODUCER_EMAILS`, `PRODUCER_TIMEZONE` | optional: producer sign-in (see [Producer sign-in](#producer-sign-in-optional)); redirect URI `https://<instance address>/auth/callback` |

   Use `OSC_PAT`, not only the instance's access token. When a parameter store is bound, Web Runner replaces `OSC_ACCESS_TOKEN` with a token that expires after an hour.
2. **Create a Web Runner instance:**
   - `SourceUrl`: this repository's HTTPS git URL
   - `OscAccessToken`: your token
   - `ConfigService`: the parameter store's name (plus `ConfigApiKey` if you use secrets)

   Web Runner runs `npm install`, `npm run build` and `npm start`. After the start, the server builds the Local commentary program files in the background (it downloads Node.js from nodejs.org; the log says `[downloads] … ready`). Until then the commentator page says the download is being prepared.
3. **Open the instance log** and follow the `Producer page:` link (with sign-in on, the page asks you to sign in; the `Emergency producer link` in the log holds the key). Setup runs are logged as `[production] [<name>] …`.
4. **Check that a commentator outside your OSC tenant can open a commentator link.** Web Runner apps are expected to be public, but this has not been verified.

The site must be served over HTTPS for the microphone to work, except on `localhost`. Web Runner instances are.

## Show checklist

1. **Plan** the production behind the cog: date, sources, clips, graphics, PiPs and positions. It is prepared automatically the day before, or with **Prepare now**.
2. **Producer page:** open the production. For each position, check the commentator's name and click **Create link**. Send each link privately: it is shown only once.
3. **EOLPC Studio:** add outputs and PiP layouts as usual, and activate the production. EOLPC only takes changes while a production is inactive, so finish editing first.
4. **Commentator:** opens the link, picks the mic and headphones, and joins. Commentators start **off air**.
5. **You:** join the commentator's intercom line in the Open Intercom web app to talk to them, and check that their channel fader in EOLPC is up.
6. **Companion:** the commentator copies the URLs from **Stream Deck (Companion)** on their page, or uses the ones shown with the link.

Productions created by hand still work: use **Manual** on the producer page.

**Two commentators in different places:** give each one their own guest slot and invite, and put both on the same intercom line. Each hears program minus their own voice, which includes their partner on air.

**Several commentators side by side with a RØDECaster Pro II:** see [docs/RODECASTER-PRO-II.md](docs/RODECASTER-PRO-II.md).

**What to do next** (OSC deployment, verification, open-sourcing): see [docs/NEXT-STEPS.md](docs/NEXT-STEPS.md).

## Known limitations

- **Partner latency.** Co-commentators in different places hear each other through the program return, which is about 0.5 s behind. EOLPC has a `low-latency-minus` return designed but not built yet.
- **Intercom rate limits.** intercom-manager rate-limits `/session` and `/heartbeat` per client IP at 10/min. Every session reaches it through this server's IP, **for all shows together**.
  - Heartbeats run about every 40 s per session, which allows about 6 sessions in total.
  - Each commentator has one session per line, so 2 commentators × 2 lines fits; 3 × 3, or two such shows at once, does not.
  - Running several shows at once needs `trustProxy` enabled in intercom-manager (so it limits per commentator, not per server), or one intercom instance per show.
- **EOLPC's built-in intercom link is not used.** Its `INTERCOM_MANAGER_URL` is not an OSC config option, and the source suggests it is incompatible with the current intercom-manager. This app talks to intercom-manager directly instead.
- **Browsers.** Use Chrome or Edge. Brave's Shields can give pages a silent microphone: the intercom connects, but only digital silence is sent. The commentator page warns Brave users. The same applies to the Open Intercom web app.
- **Audio-only guest slots.** EOLPC's own guest page always sends camera and mic. If a slot needs video, tick *Send camera* at join.
- **One server process.** Companion state and connections live in memory; a restart drops them, and pages reconnect by themselves. Productions, their state and links survive restarts (with `INSTANCE_SECRET` set). Do not run two instances on the same database: both would prepare and delete the same productions.

## Licence

The code is licensed under the [Apache License 2.0](LICENSE), and the documentation under [CC BY 4.0](LICENSES/CC-BY-4.0.txt). Third-party components and their licences are listed in [THIRD-PARTY.md](THIRD-PARTY.md), and attributions are in [NOTICE](NOTICE).
