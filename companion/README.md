<!--
SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
SPDX-License-Identifier: CC-BY-4.0
-->

# Stream Deck pages for the commentator desk

Bitfocus Companion pages for the commentator page, through Companion's own **Eyevinn: Open Intercom** module (no URLs or tokens). The commentator page connects to that module by itself, the way the Open Intercom web app does, so the keys show line names, mic and speaker state, who is speaking, and whether the desk is linked.

| File | Stream Deck |
|---|---|
| `commentator-xl.companionconfig` | Stream Deck XL (8×4) |
| `commentator-plus.companionconfig` | Stream Deck + (8 keys, touch strip, 4 knobs) |
| `commentator-plus-xl.companionconfig` | Stream Deck + XL (36 keys, touch strip, 6 knobs) |
| `commentator-duo-xl.companionconfig` | Desk for two (two commentators at one computer), Stream Deck XL |
| `commentator-duo-plus-xl.companionconfig` | Desk for two, Stream Deck + XL (three knobs each) |

## Set up (once per computer)

1. In Companion, **Buttons → Import / Export → Import** `commentary-decks.companionconfig`. Take its pages **90–98** at the same numbers, and its two connections (`Open_Intercom` on 127.0.0.1:12345, `Open_Intercom_2` on 127.0.0.1:12346). If an `Open_Intercom` connection already exists, map it, and set its *WebSocket Bind Interface* to `127.0.0.1`: Companion and the commentator page always run on the same computer, so nothing on the network should reach the module.
2. In *Surfaces*, set the Stream Deck's **rotation** to how it is mounted: 0° right side up, 180° upside down (knobs on top). The commentator page cannot change it.
3. Open the commentator link. Under **Stream Deck (Companion)** pick the **Stream Deck layout**. The page asks Companion (its HTTP API on 127.0.0.1, port 8000) to show that page on the deck, now and every time the desk opens. Chrome may ask once whether the site may reach devices on your local network: allow it.
4. The page says *Open Intercom module: connected*, and the DESK key turns green.

| Page | Layout | Desk |
|---|---|---|
| 90 | switch page: the commentator page presses its keys; never shown on a deck | |
| 91 / 92 | Stream Deck + XL, 0° / 180° | one commentator |
| 93 / 94 | Stream Deck + XL, 0° / 180° | desk for two |
| 95 / 96 | Stream Deck +, 0° / 180° | one commentator |
| 97 / 98 | Stream Deck XL (one page, no page keys: 6 lines / 3 each) | one commentator / desk for two |

Pages 90–98 are fixed so the picker always knows where to go; they replace whatever that Companion had there. The switch keys act on surface index 0 (*Surfaces*, ID column): with more than one deck on the computer, the commentary deck must be the first. Each layout is also in its own file (`commentator-….companionconfig`, `…-180` for upside down) to import a single page by hand.

Only one browser can be connected to the module. If the Open Intercom web app is open on the same computer and linked to Companion, close it, or the desk shows "another browser is connected".

## What the keys do

The module's calls are mapped like this: **call 1 = PROGRAM**, **call 2 = INTERCOM**, **calls 3–8 = the intercom lines you listen to** (your own line first, then the production's order), six at a time, **calls 9 / 10 = previous / next page of lines**, **global mute = COUGH**. A line appears on the deck when you press LISTEN (or TALK) for it on the screen; LISTEN off on the deck takes it off again and stops talking to it.

### Stream Deck + XL (right side up)

```
        c0        c1         c2       c3      |  c4   |  c5        c6         c7      c8
row 0   ON AIR    COUGH      INTERCOM state   | DESK  |  hear PGM  hear ICOM
row 1   L1 TALK   L1 LISTEN  L1 ▼     L1 ▲    |  ▲    |  L4 TALK   L4 LISTEN  L4 ▼    L4 ▲
row 2   L2 TALK   L2 LISTEN  L2 ▼     L2 ▲    | PAGE  |  L5 …
row 3   L3 TALK   L3 LISTEN  L3 ▼     L3 ▲    |  ▼    |  L6 …
strip   program    ·         intercom                    (display only)
knobs   program    ·         intercom
```

- **ON AIR** (red): a tap latches, a hold lasts while held. **INTERCOM** (orange, to the lines you have joined) and **COUGH** (mic cut): only while held. While either is held, a latched ON AIR goes **dim red** (off air for now) and turns red again when you let go. *state* shows OFF AIR / ON AIR / INTERCOM / MIC CUT.
- **Lines:** page 1 = L1–L6, page 2 = L7–L12, … ▲ = previous page, ▼ and PAGE = next (after the last page, back to the first).
- **Knobs:** turn = program / intercom level in your headphones, press = hear it or not. The strip above only shows: a stray touch does nothing.

### Stream Deck XL and Stream Deck +

- **ON AIR** (red when on air): tap on and off. **ON AIR hold**: tap latches, hold is on air only while held. Both go **dim red** while INTERCOM or COUGH holds the mic off air.
- **INTERCOM** (orange while talking): talks to the lines you have joined on the page, only while held.
- **COUGH**: mic cut everywhere while held (*MIC CUT*).
- **state** (where TALKBACK used to be): OFF AIR / ON AIR / INTERCOM / MIC CUT.
- **Per line** (XL: one column per line, the first six lines you listen to):
  - top: talk on that line (mic icon)
  - middle: LISTEN (speaker icon)
  - bottom: talk while held (red blink while someone else speaks)
- **Hear PROGRAM / INTERCOM** (speaker icon), and **louder / quieter**.
- **Knobs** (Stream Deck +): PROGRAM first, then the lines. Turn: level in your headphones. Press: hear it or not (LISTEN).
- **Touch strip** (Stream Deck +): above each knob, its name and level. Red when ON AIR, orange while talking on the line, grey text when not heard. Tap: ON AIR (PROGRAM) or talk on that line.

Levels show as the second line of each name (`producer` / `70%`).

## Desk for two

For a desk link for two commentators at one computer (a commentary unit). The page imports **two Open Intercom connections**, one per commentator: `Open_Intercom` on port **12345** (commentator 1, left half) and `Open_Intercom_2` on port **12346** (commentator 2, right half). The module only has 8 calls, so each commentator needs their own. The page sets both addresses by itself; they can be changed under *Stream Deck (Companion)* on the desk.

Each connection's calls:

| Call | | Key / knob |
|---|---|---|
| 1 | PROGRAM | **ON AIR**: tap latches, hold = on air while held; dim red while INTERCOM / COUGH is held · knob = level in their headphones, press = hear on/off |
| 2 | INTERCOM | **INTERCOM**: only while held · knob = level, press = hear on/off |
| 3 | MIC | knob = microphone level (no press) |
| 4–6 | lines | the lines this commentator **listens to**, three per page: TALK · LISTEN · ▼ quieter · ▲ louder |
| 7 | page | `1/2` … |
| 8 | name | *name* and state: ON AIR (red), INTERCOM (orange), MIC CUT (grey) |
| 9 / 10 | | previous / next page of lines |
| global mute | COUGH | **COUGH**: mic cut only while held |

Stream Deck + XL (right side up):

```
        c0        c1         c2      c3     |  c4   |  c5        c6         c7      c8
row 0   ON AIR    COUGH      INTERCOM name  | DESK  |  ON AIR    COUGH      INTERCOM name
row 1   L1 TALK   L1 LISTEN  L1 ▼    L1 ▲   |  ▲    |  L1 TALK   L1 LISTEN  L1 ▼    L1 ▲
row 2   L2 TALK   L2 LISTEN  L2 ▼    L2 ▲   | PAGE  |  L2 …
row 3   L3 TALK   L3 LISTEN  L3 ▼    L3 ▲   |  ▼    |  L3 …
strip   mic        ·         program intercom      |  mic       program    ·       intercom   (display only)
knobs   mic        ·         program intercom      |  mic       program    ·       intercom
```

- **Lines on the deck = the lines that commentator listens to**, own line first, then in the production's order: page 1 = L1–L3, page 2 = L4–L6, page 3 = L7–L9. ▲ / ▼ (and PAGE = next) page both commentators; PAGE shows each one's page (`1/2  1/1`).
- **LISTEN off** on the deck takes the line off it and ends talking to it (you never talk to a line you don't hear). New lines are added with LISTEN or TALK on the screen.
- The touch strip only shows names, on air and levels: a stray touch does nothing.
- **Whose half is whose:** commentator 1's keys, strip and knobs have a faint **dark blue** background, commentator 2's a faint **dark amber**; the middle column is neutral. Lit states (ON AIR red, INTERCOM orange, MIC CUT grey) cover the tint.

Stream Deck XL (8×4): the same four columns each, with a PAGE key (next page of that commentator's lines) in place of the name key, and no knobs (levels are on the screen).

## Change the layouts

Edit `build-configs.mjs` and run `npm run companion:build`. It writes the files again: Companion's page export format, version 7, as in the module's own config.
