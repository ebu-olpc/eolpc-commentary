<!--
SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
SPDX-License-Identifier: CC-BY-4.0
-->

# Remote control of the commentators' audio (producer's **Control**)

Status: being built, step 1 first. Decisions by the product owner on 2026-11-09 are marked **(decided)**.

## Goal

While a production runs, the producer can see and adjust each commentator's audio from the producer page, whatever the commentator uses: a RØDECaster, an Elgato Wave XLR Pro, their own USB headset or interface, one commentator or two at one desk. The commentator keeps the same controls on their own page; both sides show the same values.

## What can be controlled remotely

| Part | From the producer page |
|---|---|
| The commentator page's audio chain: mic level, cough, sidetone, hearing the partner, program / intercom level, ducking, limiter | **Yes**, through the page's existing connection to the server. The same for every device. |
| A RØDECaster's own faders, gains, processing and headphone mixes | **No**: RØDE has no remote interface. Shown, not controlled. |
| An Elgato Wave XLR Pro's own gain, phantom power and monitor mix | Only through Elgato Wave Link (Windows / macOS) and its unofficial WebSocket. Not on the Linux units. Not in scope. |
| USB headsets and interfaces | Nothing in the device; all in the page. |

## Who and what

- **Everyone signed in as a producer sees Control** (decided), on every production with a commentator connected: in *Manage productions* next to Stop, and in the opened production.
- **The producer can take a commentator off air, and hold their cough, but never put them on air** (decided).
- Every level the producer changes is changed on the commentator's page too, and the commentator is told ("The producer set your program level to 80 %"). Whoever changes it last wins.
- **Device profiles are applied** (decided): when the page recognises the device (RØDECaster, Wave XLR, USB headset), it sets that device's defaults the first time it is used, and says so.
- **A limiter on the air feed** (decided), on by default, so a shout cannot clip on air (most needed with devices without faders).

## The settings

Per commentator (at a desk for two, per commentator, side by side):

| Setting | Range | Commentator | Producer |
|---|---|---|---|
| Microphone level | 0–200 % | yes | yes |
| Program in headphones | 0–200 % | yes | yes |
| Intercom in headphones | 0–200 % | yes | yes |
| Sidetone (own mic) | 0–100 % | yes | yes |
| Hear the other commentator (desk for two) | 0–100 % | yes | yes |
| Program duck during intercom | −40–0 dB | yes | yes |
| Limiter on the air feed | on / off | yes | yes |
| Off air | – | (TALK / ON AIR) | **off only** |
| Cough | hold | yes | hold |
| Meters: mic, program heard, intercom heard; clip warning | – | yes | yes |
| Devices (mic, headphones) and the recognised kind | – | picks them | sees them |
| Connection: state, packet loss, round trip; SRT / Local commentary; CPU | – | Connection details | sees them |

## How it works

- **Commentator page → server:** the existing bridge WebSocket (`/ws`, one channel per production and position) carries, besides the state it sends today, `levels` (on change), `devices` (on join and change) and, only while a producer watches, `meters` (4 a second).
- **Producer page → server:** a new WebSocket `/control?production=<id>`. Accepted with the producer's sign-in cookie or the producer key, and only from the app's own pages (Origin check). The server sends a snapshot of the production's commentators, then every change and the meters; it tells the commentator pages when the first producer starts watching and when the last one stops.
- **Producer → commentator:** `set` (a level patch, checked and clamped on the server and again on the page) and `command` (only `mode/off`, `cough/down`, `cough/up`). Every change is logged with who made it, like other producer changes.
- **The commentator's Audio panel:** the levels move behind an **Audio** button on the desk (a panel over the desk), the same controls the producer sees.

## Steps

1. **Levels, meters, off air and cough, both ways.** The control connection, the producer's Control view (one card per commentator), and the commentator page applying and announcing the producer's changes. *Done 2026-11-09.*
2. **The commentator's Audio panel; devices and device profiles.** Recognise RØDECaster / Wave XLR / USB headset by name, apply its defaults once. *Done 2026-11-09* (`src/devices.ts`, `src/audio-panel.ts`): RØDECaster and Elgato Wave → sidetone and partner 0; anything else → sidetone 25 %, partner 80 % (desk for two). Applied once per microphone + headphones + single/desk-for-two; **Reset levels for this device** applies it again. The kind goes to Control with the device names.
3. **Limiter** (and a high-pass filter against rumble) on the air feed, on by default, switchable on both sides. *Done 2026-11-09* (`src/audio-engine.ts`): air feed only; 80 Hz 12 dB/oct high-pass, then a DynamicsCompressorNode at −3 dBFS / 20:1 / no knee / 1 ms attack / 100 ms release, then a −1.71 dB trim that takes off Web Audio's make-up gain. Switched by parameters (high-pass to 5 Hz, ratio 1 and trim 0 dB), never by rerouting, so the feed's delay stays the same. Switches `airLimiter` / `airLowCut` go through `set` like the levels. The meters report `limit` (the most gain reduction in each 250 ms), shown in Control.
4. **Connection health** in the Control view. *Done 2026-11-09* (`src/health.ts`): while a producer watches, each page sends `health` every 2 s: a list of its connections, each with a grade (ok / warn / bad / off), state, round trip, loss over the last interval and audio jitter (WebRTC `getStats`), or process state, fps, speed and reconnects (Local commentary's SRT links); plus Local commentary's CPU and whether the page is in a background tab. Limits: loss 1 % / 5 %, round trip 300 / 1000 ms, jitter 30 / 100 ms. The server passes it on unchanged. Control shows the worst grade as a dot by the state badge, the list under **Connections** (opened by itself when something is red), and a warning when a connected page has sent nothing for 6 s.
