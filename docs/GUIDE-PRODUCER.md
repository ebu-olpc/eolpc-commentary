<!--
SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
SPDX-License-Identifier: CC-BY-4.0
-->

# Producer's guide

This guide is for the producer: you plan the show, send the commentators their links, and keep an eye on them during the broadcast. The commentators have their own guide: [GUIDE-COMMENTATOR.md](GUIDE-COMMENTATOR.md).

## What the app does

The commentary app connects commentators to a show from wherever they are: they see and hear the program, talk on air, and talk to the production team on intercom. A show is a **production** in the app. Each production uses one of three ways of moving the picture and the commentary:

| | Picture to the commentator, commentary back | Use it when |
|---|---|---|
| **EOLPC** | Through EOLPC, the cloud vision mixer | The show is mixed in EOLPC |
| **Local SRT** | Straight between your production (vMix, an OB van, an encoder) and the commentator's computer, over SRT | The show is mixed anywhere else |
| **WebRTC gateway** | Through a WebRTC gateway (e.g. from an SMPTE 2110 production) | Your technical team has set one up |

Intercom always goes through Open Intercom: every commentator has their own line, and you join it from the Open Intercom app to talk to them.

## Signing in

Open the producer page (`https://<server>/producer`) and **Sign in with Google** with your work account. The sign-in lasts until 04:00 the next night. If sign-in is not set up, or Google is down, use **Use the producer key instead** with the key you got from the administrator.

## Planning a production

Click the **cog** next to *Productions* → **New production**.

1. **Name** (no spaces, e.g. `jalkapallo_1101`) and **Broadcast starts**. **Broadcast ends** is optional: at that time the production stops by itself.
2. **Commentator positions**: how many commentators (1–4), their names if you know them, and the **intercom line prefix** (lines are called `<prefix>1`, `<prefix>2`, …).
3. **Program and commentary**: pick EOLPC, Local SRT or WebRTC gateway, and fill in its part:
   - **EOLPC:** the **incoming stream** (the source the commentators watch and hear) and optionally more sources, clips and graphics. Or pick an **existing EOLPC production**, the input the commentators watch, and a guest slot per commentator. Tick **Start in EOLPC automatically** if EOLPC should start by itself (default 30 minutes before the start; EOLPC costs while it runs).
     **Send the incoming stream to the commentators undelayed** (on by default): as with Local SRT, the commentators always see and hear that one input, before any delay you set on it in Studio, with the PGM as a small picture. They cannot swap the two. Off: they see and hear the PGM. EOLPC makes that picture when it starts; it works for SRT, EFP and clip sources (needs EOLPC v0.8.0). Turned on while EOLPC runs: **Stop**, then **Save** again. Links made before still work; the page finds the preview when it joins.
   - **Local SRT:** the SRT settings as in vMix: **incoming stream** (and optionally the **PGM** for the picture-in-picture), and per commentator where their **commentary goes**. **Picture for the commentators** (720p is right for most) and **Commentator video** (audio only, or their webcam).
   - **WebRTC gateway:** the addresses and tokens your technical team gives you.
4. **Intercom:** a new Open Intercom production for this show (the default), or an existing one and a line per commentator.
5. **Save.**

The production appears as a tile. **Duplicate** copies it to the next day with the next name, for a series of matches.

### What happens next, by itself

| Status | Meaning |
|---|---|
| **Planned** | Saved; nothing is created yet. |
| **Ready (not started)** | 24 hours before the start (or with **Prepare now**) the app creates the EOLPC and intercom productions. Links can now be made and tested. |
| **Starting…, Running** | EOLPC is running (automatically, with **Start now**, or from EOLPC Studio). Local SRT and WebRTC productions are *Running* as soon as a commentator is connected. |
| **Running · on air** | A commentator is talking on air. |
| **Stopped** | After **Stop**, or at the end time. Commentators are taken out of the desk. **Start now** runs it again. |

Seven days after the broadcast the production is deleted, together with what the app created in EOLPC and Open Intercom. Anything you picked that already existed is left alone.

## Sending the links

Open the production (click its tile). For each commentator:

1. Check the name, and how long the link is valid (**Links valid (hours)**: by default until a few hours after the broadcast, 2 hours after its end time when one is set).
2. **Create link**, and send it to the commentator privately (by email or chat). Anyone with the link can join as that commentator.
3. **Open here** opens the commentator's page in a new tab on your own computer, for testing.

**Two commentators at one computer** (a commentary unit, or two headsets on one laptop): use the violet **Desk for two** row. Pick the two positions, **Create desk link**, and send that one link. Both commentators then work from the same screen and Stream Deck.

A new link is needed for every show. If the commentator lost theirs, make a new one.

## During the show

### Control: the commentators' audio

While a production runs, **Control** (in the opened production, and next to Stop in *Manage productions*) opens a window with a card per commentator:
- what they are doing (OFF AIR, ON AIR, INTERCOM, COUGH), what they use (RØDECaster, Elgato Wave, or a USB headset or sound card) with their microphone and headphones, and live meters of their microphone, the program and the intercom they hear (red near clipping);
- their levels: **microphone**, **program** and **intercom** in their headphones, **sidetone**, **hear partner** (desk for two) and the **program duck** during intercom. Move a slider and it changes on the commentator's page at once; they are told what you changed. They can change it back: the last change wins;
- **Limiter on air** and **Low cut on air (80 Hz)**, both on by default. The line above the levels says when the limiter is working ("turning the commentary down 4.0 dB"): in orange, and in red from 6 dB, when the commentator is too loud and their microphone should come down;
- **Take off air**, and **Cough (hold)** to cut their microphone while you hold it. Putting someone on air is only ever done by the commentator;
- **Connections**: a dot next to their state sums up all their connections: green fine, orange at risk, red broken, grey not in use (a commentator without a Stream Deck has a grey one). Open **Connections** to see each one: program in, commentary out, each intercom line, the Stream Deck, with round trip, packet loss and jitter where the browser measures them (SRT links: frame rate, speed and reconnects). It opens by itself when something breaks. Also shown: Local commentary's CPU use (red from 85 %), a page left in a background tab, and a page that has stopped reporting for 6 s or more (asleep, frozen or off the network).

Everyone signed in as a producer can open Control. Close it with **Close** or Esc.

Keep the production open on the producer page. Each commentator's row shows:

- **not joined:** they haven't opened their link yet;
- **joined:** they are at their desk;
- **running:** their picture and sound are flowing;
- **on air:** they are talking on air right now.

To talk to a commentator, join their intercom line in the Open Intercom app (`<prefix>1`, …). They hear you in their headphones, and talk back with their INTERCOM button.

**Stop** ends the production for everyone: EOLPC stops, and every commentator is taken out of the desk. It asks first.

For Local SRT productions with *Also offer the commentary as WebRTC*, each commentator's row also shows a link to play their commentary on their own local network (e.g. in an OBS Browser Source there).

## Measuring the picture's delay

To know how late a commentator's picture reaches the vision mixer (all encoders, relays and decoders on the way included):

1. The commentator (or you, with **Open here**) ticks **Time** under *Connection details* on their page. Their camera picture becomes a QR code and the time, `HH:MM:SS:ms`, in Finnish time.
2. At the vision mixer, open **`https://<server>/latency`** on a phone (Android or iPhone).
3. Once per phone: open **Show time** on a screen next to the phone, point the phone at it, press **Calibrate**. This takes the phone's own camera delay off.
4. **Measure**, and point the phone at wherever the commentator's picture is shown (vMix multiview, a monitor). The big number is the delay.

Both ends take their time from the server, which uses the Finnish NTP time servers. If the picture says the time is *not Finnish NTP time* (in red), the measurement is less precise.

## When something is wrong

| What you see | What to try |
|---|---|
| A commentator can't get in | Make a new link. An old link expires, and stops working once the production is deleted or stopped. |
| A commentator is *joined* but not *running* (Local SRT) | Their Local commentary isn't receiving your SRT. Check your SRT output and the addresses in the production. |
| No sound from a commentator | Are they *on air*? They are only heard while ON AIR / TALK is on. Is their fader up in your mixer? |
| The production stays *Planned* | **Prepare now** in the opened production. |
| EOLPC didn't start | **Start now**, or start it in EOLPC Studio. |

The technical reference is the [README](../README.md).
