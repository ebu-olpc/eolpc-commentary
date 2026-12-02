<!--
SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
SPDX-License-Identifier: CC-BY-4.0
-->

# Commentator's guide

You commentate from wherever you are: your producer sends you a link, you open it, and you see and hear the program, talk on air, and talk to the production team. This guide shows how.

## What you need

- **The link** from your producer. It is personal and valid for one show: don't pass it on.
- **A computer with Chrome or Edge** (not Brave: it can send silence instead of your voice). Or a **commentary unit**, which is ready to go (see the end of this guide).
- **Closed headphones and a microphone**: a USB headset, or a sound card or mixer such as a RØDECaster. Headphones are a must: the app doesn't remove echo, so loudspeakers would be heard on air.
- **A webcam**, if the producer wants your picture.
- **A Stream Deck**, if you have one. Everything also works with the mouse and the keyboard.

## Joining

1. **Open the link.** Allow the microphone (and the camera) when the browser asks.
2. **Pick your microphone and headphones** in the lists. Tick **Send camera** if the producer wants your picture, and pick the camera in the list under it.
3. **Some shows need Local commentary**, a small program on your computer. The page tells you if it does:
   - The first time, use **Install Local commentary**: download the program, open it, and leave its window open. (On Windows, if it warns about an unknown program: *More info → Run anyway*.)
   - After that, the page's **Start Local commentary** button starts it. Tick *Always allow* when the browser asks.
4. **Join commentary.**

You start **off air**: nobody hears you until you switch on air.

## At the desk

The program plays in the middle, with its sound in your headphones.

### On air, intercom, cough

| Button | What it does | Keyboard (one commentator) |
|---|---|---|
| **TALK** (one commentator) / **ON AIR** (desk for two) | You are on air: your voice goes into the show. Red while on. Press again to go off air. Dimmed while you hold INTERCOM or COUGH: you are off air for that moment. | F1 |
| **INTERCOM** | Talk to the production team instead of on air, only while you hold it. When you let go, you are back where you were (on air or off). | hold F2 or F3 |
| **COUGH** | Cuts your microphone everywhere, only while you hold it. | hold Space or F4 |

At a desk for two the keyboard has no shortcuts (it couldn't tell the two of you apart): use the buttons or the Stream Deck.

The meters show your microphone and what you hear. The big badge says what you are doing: **OFF AIR**, **ON AIR**, **INTERCOM →** *line*, or **COUGH — MIC CUT**.

### Intercom lines

The production team talks to you on intercom **lines**. Your own line is joined when you start. Each line has two buttons:

- **TALK** (orange): you talk to that line when you press INTERCOM. Press again to leave the line.
- **LISTEN** (green): you hear that line. Switching LISTEN off also stops you talking to it: you never talk to people you can't hear.

With one commentator, keys **1–9** switch TALK on the lines in order, **Shift + 1–9** switch LISTEN.

### Levels

The producer can see your levels and meters and change them from their side (and take you off air or cut your microphone for a moment); the page tells you when they do. Only you can put yourself on air.

Press **Audio** (top right with one commentator; in your own column at a desk for two) to open your levels:
- **Microphone**: your microphone's level, for sound cards without a volume knob.
- **Program**, **Intercom**: how loud you hear the program and the intercom.
- **Sidetone (own mic)**: hearing your own voice in the headphones.
- At a desk for two, **Hear** *your partner*: hearing the other commentator.

The page sees what you are using and sets sidetone and your partner for it the first time you join with those devices (it tells you so):
- **RØDECaster** or **Elgato Wave**: both at zero, because the mixer does them itself in its headphone mix.
- **Any other USB headset or sound card**: sidetone 25 %, your partner 80 %.

After that, your own changes stay. **Reset levels for this device** in the Audio window sets them back.

Also in the Audio window, both on unless you or the producer switch them off:
- **Limiter on air**: catches a shout before it distorts. Normal speech passes untouched.
- **Low cut on air**: removes rumble, handling noise and wind below 80 Hz. Switch it off if your mixer already does this.

### The picture

- **PiP** (or the **P** key) shows a small second picture in a corner; click it to move it to another corner.
- The big picture is the **incoming stream**: the input the producer picked, and what you hear. With EOLPC it comes undelayed, before any delay the production puts on it. The small picture is the **PGM** (what goes out). A note when you join names the incoming stream. Without one, the big picture is the PGM.
- **Fullscreen** (or the **F** key) fills the screen with the picture; **Esc** leaves.

### Leaving

**Leave** (top right) ends your session. If the producer stops the show, you are taken out of the desk with a message. Local commentary closes by itself half a minute later.

## Two commentators at one computer (desk for two)

With a **desk link**, both of you work from the same screen: commentator 1 on the left, commentator 2 on the right, the picture in the middle.

- On the setup screen, each of you picks your own microphone and headphones (on a commentary unit with a RØDECaster they are picked by themselves). You can't both use the same microphone.
- The camera is for commentator 1.
- Each of you has your own ON AIR, INTERCOM, COUGH, levels and intercom lines, in your own column.

## The Stream Deck

If your desk has a Stream Deck with Companion, it works the moment you join: the page connects to it by itself. Under **Stream Deck (Companion)**, pick the **Stream Deck layout** that matches your deck (and whether it stands upside down); the deck switches to it.

On a Stream Deck + XL:
- **Top row:** ON AIR, COUGH, INTERCOM, and your name with what you are doing.
- **Below:** one row per intercom line you listen to: TALK, LISTEN, quieter, louder. **▲ / ▼** in the middle show more lines.
- **Knobs:** microphone, program, intercom. Pressing the program or intercom knob mutes it.
- At a desk for two, the left half is commentator 1's (blue tint), the right half commentator 2's (amber tint).

## On a commentary unit

A commentary unit is a small computer that starts straight into the commentary app.

1. **Plug in** the RØDECaster or headsets and the Stream Deck, and switch the RØDECaster on, **before** switching the unit on.
2. The unit shows *Waiting for the network…* until it is online, then the start page.
3. Under **Commentator?**, paste the link your producer sent (or press **Open the last link**).
4. Continue as in *Joining* above.

At the bottom of the start page and the setup screen: **Restart unit** and **Shut down unit**. Press twice to confirm. Shut the unit down this way before switching off its power. These buttons are not shown while you are at the desk.

## When something is wrong

| What you see | What to try |
|---|---|
| Your microphone or headphones aren't in the list | Plug them in, then reload the page (or restart the commentary unit). |
| Nobody hears you | Are you ON AIR? Is COUGH on? Do the meters move when you talk? Not using Brave? |
| You hear no program | Check *Program* under Audio, and that the program isn't muted on the Stream Deck. |
| *Local commentary is not running* | Press **Start Local commentary**. If nothing happens, install it (step 3 of *Joining*). |
| The picture freezes or says *reconnecting* | It comes back by itself; tell your producer if it doesn't within a minute. |
| The link doesn't work | It may have expired: ask your producer for a new one. |

When you need help, tell your producer what the page says, and the time.
