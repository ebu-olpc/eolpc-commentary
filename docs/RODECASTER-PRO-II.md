<!--
SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
SPDX-License-Identifier: CC-BY-4.0
-->

# Several commentators at one desk with a RØDECaster Pro II

This guide covers two or more commentators sitting side by side, sharing one RØDECaster Pro II and one computer running the commentary app.

## The idea

The RØDECaster mixes the commentators' microphones locally, so they hear each other in their headphones **with no delay**. The computer sends that mix to EOLPC as **one commentator position**. It plays the program return and the producer's intercom back into the RØDECaster's headphone mix.

```
 mic 1 ─┐                         ┌──────────── RØDECaster Pro II ─────────────┐
 mic 2 ─┼─► channels 1–4 ─► mix ──┼─► "Chat" USB device ─► app mic ─► EOLPC (WHIP)
 mic 3 ─┘    (mute = cough)       │                                             │
                                  │   app headphones ─► "Chat" USB device ─► USB fader
 headphones 1–4 ◄─────────────────┤   (program-minus + intercom)                │
                                  └─────────────────────────────────────────────┘
```

Why the **Chat** device:
- The RØDECaster's Chat USB device is built for call apps. What it sends to the computer is everything **except** what the computer plays back on Chat.
- So the program return never loops back into EOLPC: the RØDECaster itself provides the mix-minus.
- On Windows it appears as something like *RØDECaster Pro II Chat*. Device names can differ with firmware.

## Setup

**On the RØDECaster:**
1. Connect each mic to its own channel (inputs 1–4) and set the gain with the commentator speaking at match level.
2. Use the built-in processing per channel (high-pass, compressor, noise gate) as you would for a podcast. The app adds no processing.
3. Mute or turn down everything that must not go on air: sound pads, Bluetooth, USB 2.
   - Everything in the main mix except the Chat return goes to EOLPC.
4. Connect USB 1 to the computer.

**In the commentary app** (one link for the whole desk, e.g. position `commentator1`):

| Setting | Value |
|---|---|
| Microphone | RØDECaster **Chat** |
| Headphones | RØDECaster **Chat** |
| Sidetone | **0**. The RØDECaster already monitors the mics with no delay. |
| I hear | **Program minus me** |
| Send camera | off, unless the slot needs video |

Set the program return level on the RØDECaster's Chat USB fader, or with *Program return* in the app.

Do **not** use the RØDECaster's *Main* device as the app's microphone. The program return played into the RØDECaster would go back out to EOLPC: you would hear an echo of the program, and the operator would hear program inside program.

## Who controls what

| Action | Where | Affects |
|---|---|---|
| Cough / mute one commentator | that commentator's **channel mute** on the RØDECaster (or a SmartPad set to mute) | only that commentator |
| On air / off air (TALK) | app TALK button, F1, or a Companion button | the whole desk |
| Talk to the producer (INTERCOM / hold talkback) | app, F2 / F3, or Companion | the whole desk speaks on the intercom line |
| Producer talks to the desk | producer joins the desk's intercom line | heard by all commentators |
| Program return level | RØDECaster Chat USB fader | all headphones |
| Individual headphone volume | RØDECaster headphone knobs | one commentator |

The desk starts **off air** when the app joins. One TALK press puts the whole desk on air.

A single Stream Deck works well for the desk with Companion:
- TALK toggle (`/api/<position>/talk/toggle`)
- INTERCOM hold (`talkback/down` on press, `talkback/up` on release)
- tally from `state/onAir`

Leave individual coughs on the RØDECaster.

## Levels

- Watch the app's **Mic** meter: it shows the desk mix as it goes to EOLPC. Aim for normal speech around a third to half of the meter, with the loudest moments staying out of the red.
- With several commentators the sum is louder than one voice; trim on the RØDECaster's main output, not on each mic.
- EOLPC receives the desk as a single channel, so the production mixes the whole desk with one fader.

## What this setup does not do

- **No separate EOLPC fader per commentator.** If the production needs one, each commentator needs their own position: their own computer (or tablet) and audio interface, and their own link.
  - Browsers only take the first two channels of an audio device. So the RØDECaster's multitrack mode cannot be split into separate positions on one computer.
- **No individual talkback to the producer.** The whole desk switches to intercom together.

## Mixing a desk with a remote commentator

Give the remote commentator their own position (link) and give the desk its own position.
- The desk hears the remote commentator through the program return, about half a second late.
- The remote commentator hears the desk the same way.
- Both talk to the producer on their own intercom lines.

Commentators at the desk still hear each other with no delay.
