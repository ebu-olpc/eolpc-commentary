#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Builds the Companion page exports for the commentator desk (one page each):
 *
 *   commentator-xl.companionconfig        Stream Deck XL (8×4)
 *   commentator-plus.companionconfig      Stream Deck + (8 keys, touch strip, 4 knobs)
 *   commentator-plus-xl.companionconfig   Stream Deck + XL (36 keys, touch strip, 6 knobs)
 *   commentator-duo-xl.companionconfig    two commentators at one desk (src/duo.ts), Stream Deck XL
 *   commentator-duo-plus-xl.companionconfig  the same, Stream Deck + XL (three knobs each)
 *
 * The desk-for-two pages use the module twice, one connection per commentator
 * (Open_Intercom on port 12345, Open_Intercom_2 on 12346); see
 * connectOpenIntercomSeat in src/companion-oi.ts for their calls.
 *
 * …-180 files: the same for a deck mounted upside down, with Companion's rotation
 * at 180° (Companion's grid then has the knobs in row 0 and the strip in row 1).
 *
 *   commentary-decks.companionconfig   every layout at a fixed page, for the
 *                                      commentator page's "Stream Deck layout" picker:
 *     page 90  switch page: its keys put surface 0 on pages 91–98 (pressed by the
 *              commentator page through Companion's HTTP API; never shown on a deck)
 *     91 / 92  Stream Deck + XL 0° / 180°, one commentator
 *     93 / 94  Stream Deck + XL 0° / 180°, desk for two
 *     95 / 96  Stream Deck + 0° / 180°, one commentator
 *     97 / 98  Stream Deck XL, one commentator / desk for two
 *   (the same table is DECK_LAYOUTS in src/deck-layout.ts)
 *
 * They use Bitfocus Companion's "Eyevinn: Open Intercom" module (connection
 * label Open_Intercom, WebSocket port 12345), which the commentator page
 * connects to (src/companion-oi.ts):
 *
 *   call 1  PROGRAM    toggle = ON AIR · push-to-talk = on air (tap latches, hold = while held)
 *                      output mute = hear the program · volume = program level
 *   call 2  INTERCOM   push-to-talk = INTERCOM to the joined lines while held (momentary only)
 *                      output mute = hear the intercom · volume = intercom level
 *   call 3–8 the lines listened to, six a page: toggle = talk on the line · push-to-talk = while held ·
 *                      output mute = LISTEN (off: the line leaves the deck) · volume
 *   call 9 / 10        previous / next page of lines
 *   global mute        COUGH (sent on press and release: hold to cough)
 *
 * INTERCOM and COUGH keys are momentary on every page; the ON AIR keys go a dim red while
 * either holds the mic off air ($(Open_Intercom:Channel1IsSomeoneSpeaking), set by the page).
 *
 * Format: Companion's page export, version 7 (as the module's own config; newer
 * Companions upgrade it on import), gzip-compressed JSON.
 *
 *   node companion/build-configs.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONN = 'commentaryOpenIntercom';
const LABEL = 'Open_Intercom';
const v = (name, label = LABEL) => `$(${label}:${name})`;
/** The module's connections: one for a single commentator, one more for the second at a desk for two. */
const CONNS = [
  { id: CONN, label: LABEL, port: '12345' },
  { id: 'commentaryOpenIntercom2', label: 'Open_Intercom_2', port: '12346' },
];

// Colours (Companion stores 0xRRGGBB as a number).
const RED = 0xd93025;
const ORANGE = 0xf2a900;
const GREEN = 0x2fbf71;
const GREY = 0x5f6b7a;
const DARK = 0x16191e;
const BLACK = 0x000000;
const WHITE = 0xffffff;
const DIM = 0x858585;
/** ON AIR latched but held off air by INTERCOM or COUGH: a dimmed red. */
const DIM_RED = 0x4a1612;

let n = 0;
const id = () => `cmt${(n++).toString(36).padStart(5, '0')}`;

const act = (definitionId, index, connectionId = CONN) => ({
  type: 'action',
  id: id(),
  connectionId,
  definitionId,
  options: index === undefined ? {} : { channelIndex: index },
});
const fb = (definitionId, index, style, connectionId = CONN) => ({
  type: 'feedback',
  id: id(),
  connectionId,
  definitionId,
  options: index === undefined ? {} : { channelIndex: index },
  isInverted: false,
  ...(style ? { style } : {}),
});
/** Companion's own "check expression" feedback, e.g. !$(Open_Intercom:Channel1InputMute). */
const when = (expression, style) => ({
  type: 'feedback',
  id: id(),
  connectionId: 'internal',
  definitionId: 'check_expression',
  options: { expression },
  isInverted: false,
  style,
});

function button({ text = '', size = 'auto', color = WHITE, bgcolor = BLACK, down = [], up = [], rotateLeft, rotateRight, feedbacks = [] }) {
  const rotary = !!(rotateLeft || rotateRight);
  return {
    type: 'button',
    style: { text, textExpression: false, size, alignment: 'center:center', pngalignment: 'center:center', color, bgcolor, show_topbar: false },
    options: { rotaryActions: rotary, stepAutoProgress: true },
    feedbacks,
    steps: {
      0: {
        action_sets: { down, up, ...(rotary ? { rotate_left: rotateLeft ?? [], rotate_right: rotateRight ?? [] } : {}) },
        options: { runWhileHeld: [] },
      },
    },
  };
}

// Calls: 1 PROGRAM, 2 INTERCOM, 3… the intercom lines.
const PROGRAM = 1;
const INTERCOM = 2;
const line = (i) => i + 2; // line 1 = call 3
const offline = when(`!${v('IsConnected')}`, { color: DIM, bgcolor: DARK });
/**
 * ON AIR keys dimmed while INTERCOM or COUGH holds the mic off air (the page sets call 1's
 * "someone speaking" for that); back to red when the key is let go.
 */
const onAirPaused = (label = LABEL, style = {}) =>
  when(v(`Channel${PROGRAM}IsSomeoneSpeaking`, label), { color: DIM, bgcolor: DIM_RED, ...style });

// ---- Keys ----
const onAir = () =>
  button({
    text: 'OFF AIR', size: '18', color: DIM, bgcolor: DARK,
    down: [act('toggle_input_mute', PROGRAM)],
    feedbacks: [when(`!${v('Channel1InputMute')}`, { text: 'ON AIR', color: WHITE, bgcolor: RED }), onAirPaused(LABEL, { text: 'ON AIR' }), offline],
  });
const onAirHold = () =>
  button({
    text: 'ON AIR\\nhold', size: '14', color: DIM, bgcolor: DARK,
    down: [act('push_to_talk_start', PROGRAM)], up: [act('push_to_talk_stop', PROGRAM)],
    feedbacks: [when(`!${v('Channel1InputMute')}`, { color: WHITE, bgcolor: RED }), onAirPaused(), offline],
  });
/** INTERCOM, momentary only: talks to the joined lines while held. */
const intercom = () =>
  button({
    text: 'INTERCOM', size: '14', color: WHITE, bgcolor: DARK,
    down: [act('push_to_talk_start', INTERCOM)], up: [act('push_to_talk_stop', INTERCOM)],
    feedbacks: [when(`!${v('Channel2InputMute')}`, { color: BLACK, bgcolor: ORANGE }), offline],
  });
const cough = () =>
  button({
    text: 'COUGH', size: '18', color: WHITE, bgcolor: DARK,
    // Sent on press and on release: the mic is cut while the key is held.
    down: [act('toggle_global_mute')], up: [act('toggle_global_mute')],
    feedbacks: [when(v('GlobalMute'), { text: 'MIC CUT', color: WHITE, bgcolor: GREY }), offline],
  });
const hear = (call) =>
  button({ size: '14', down: [act('toggle_output_mute', call)], feedbacks: [fb('GetOutputMuteButtonStatus', call)] });
const level = (call, delta) =>
  button({
    text: `${v(`Channel${call}Name`)}\\n${delta > 0 ? '▲ louder' : '▼ quieter'}`, size: '7', color: WHITE, bgcolor: DARK,
    down: [act(delta > 0 ? 'increase_volume' : 'decrease_volume', call)],
    feedbacks: [offline],
  });
/** ON AIR as one key: a tap latches, a hold lasts while held (the page's tap/hold logic). */
const onAirTapHold = () =>
  button({
    text: 'ON AIR', size: '18', color: DIM, bgcolor: DARK,
    down: [act('push_to_talk_start', PROGRAM)], up: [act('push_to_talk_stop', PROGRAM)],
    feedbacks: [when(`!${v('Channel1InputMute')}`, { color: WHITE, bgcolor: RED }), onAirPaused(), offline],
  });
/** The commentator's state at a glance: OFF AIR, ON AIR, INTERCOM or MIC CUT. */
const airState = () =>
  button({
    text: 'OFF AIR', size: '14', color: DIM, bgcolor: DARK,
    feedbacks: [
      when(`!${v('Channel2InputMute')}`, { text: 'INTERCOM', color: BLACK, bgcolor: ORANGE }),
      when(`!${v('Channel1InputMute')}`, { text: 'ON AIR', color: WHITE, bgcolor: RED }),
      when(v('GlobalMute'), { text: 'MIC CUT', color: WHITE, bgcolor: GREY }),
      offline,
    ],
  });
// Calls 9 and 10: the page turns its pages of lines (the module passes these indexes on).
const PREV_PAGE = 9;
const NEXT_PAGE = 10;
const pageKey = (text, index, size = '18') => button({ text, size, color: WHITE, bgcolor: DARK, down: [act('toggle_input_mute', index)], feedbacks: [offline] });
const status = () =>
  button({
    text: 'DESK\\nnot linked', size: '14', color: WHITE, bgcolor: RED,
    feedbacks: [when(v('IsConnected'), { text: 'DESK\\nlinked', color: BLACK, bgcolor: GREEN })],
  });
/** Per line: TALK (latched), LISTEN, and talk while held, with the module's icons and line names. */
const lineTalk = (call) => button({ size: '14', down: [act('toggle_input_mute', call)], feedbacks: [fb('GetInputMuteButtonStatus', call)] });
const lineListen = (call) => button({ size: '14', down: [act('toggle_output_mute', call)], feedbacks: [fb('GetOutputMuteButtonStatus', call)] });
const linePtt = (call) =>
  button({
    text: `${v(`Channel${call}Name`)}\\nhold`, size: '14', color: WHITE, bgcolor: DARK,
    down: [act('push_to_talk_start', call)], up: [act('push_to_talk_stop', call)],
    feedbacks: [fb('IsButtonDisabled', call, { color: DIM, bgcolor: BLACK }), fb('GetIsSomeoneSpeakingIndicator', call)],
  });

// ---- Stream Deck + touch strip and knobs ----
/** Touch strip segment: name and level; tap = ON AIR (program) or talk on the line. */
const strip = (call) => {
  const live = call === PROGRAM ? { text: `ON AIR\\n${v('Channel1Name')}`, color: WHITE, bgcolor: RED } : { color: BLACK, bgcolor: ORANGE };
  return button({
    text: v(`Channel${call}Name`), size: '18', color: WHITE, bgcolor: DARK,
    down: [act('toggle_input_mute', call)],
    feedbacks: [
      // Not heard: grey text.
      when(v(`Channel${call}OutputMute`), { color: DIM }),
      when(`!${v(`Channel${call}InputMute`)}`, live),
      ...(call === PROGRAM ? [onAirPaused()] : []),
      fb('IsButtonDisabled', call, { color: DIM, bgcolor: BLACK }),
      ...(call >= 3 ? [fb('GetIsSomeoneSpeakingIndicator', call)] : []),
    ],
  });
};
/** Touch strip segment that only shows (name, level, on air): a stray touch does nothing. */
const stripShow = (call) =>
  button({
    text: v(`Channel${call}Name`), size: '14', color: WHITE, bgcolor: DARK,
    feedbacks: [
      when(v(`Channel${call}OutputMute`), { color: DIM }),
      when(`!${v(`Channel${call}InputMute`)}`, call === PROGRAM ? { color: WHITE, bgcolor: RED } : { color: BLACK, bgcolor: ORANGE }),
      ...(call === PROGRAM ? [onAirPaused()] : []),
      offline,
    ],
  });
/** Knob: turn = level, press = hear / LISTEN on or off. */
const knob = (call) =>
  button({
    text: v(`Channel${call}Name`), size: '14',
    down: [act('toggle_output_mute', call)],
    rotateLeft: [act('decrease_volume', call)],
    rotateRight: [act('increase_volume', call)],
  });

// ---- Pages ----
function page(name, columns, rows, cells) {
  const controls = {};
  for (const [[r, c], ctl] of cells) (controls[r] ??= {})[c] = ctl;
  return { name, controls, gridSize: { minColumn: 0, maxColumn: columns - 1, minRow: 0, maxRow: rows - 1 } };
}
const linesBlock = (count, firstRow = 1) =>
  Array.from({ length: count }, (_, i) => [
    [[firstRow, i], lineTalk(line(i + 1))],
    [[firstRow + 1, i], lineListen(line(i + 1))],
    [[firstRow + 2, i], linePtt(line(i + 1))],
  ]).flat();

const layouts = {
  // XL 8×4: commentary keys on top, six lines below (TALK / LISTEN / hold), levels on the right.
  'commentator-xl': page('Commentary (XL)', 8, 4, [
    [[0, 0], onAir()], [[0, 1], onAirHold()], [[0, 2], intercom()], [[0, 3], airState()],
    [[0, 4], cough()], [[0, 5], hear(PROGRAM)], [[0, 6], hear(INTERCOM)], [[0, 7], status()],
    ...linesBlock(6),
    [[1, 6], level(PROGRAM, +1)], [[2, 6], level(PROGRAM, -1)], [[3, 6], level(INTERCOM, +1)],
    [[1, 7], level(INTERCOM, -1)],
  ]),
  // Stream Deck +: 8 keys (rows 0–1), touch strip (row 2), knobs (row 3).
  // Knobs and strip: PROGRAM, then lines 1–3.
  'commentator-plus': page('Commentary (Stream Deck +)', 4, 4, [
    [[0, 0], onAir()], [[0, 1], intercom()], [[0, 2], airState()], [[0, 3], cough()],
    [[1, 0], linePtt(line(1))], [[1, 1], linePtt(line(2))], [[1, 2], linePtt(line(3))], [[1, 3], status()],
    [[2, 0], strip(PROGRAM)], [[2, 1], strip(line(1))], [[2, 2], strip(line(2))], [[2, 3], strip(line(3))],
    [[3, 0], knob(PROGRAM)], [[3, 1], knob(line(1))], [[3, 2], knob(line(2))], [[3, 3], knob(line(3))],
  ]),
  // Stream Deck + XL (right side up): 36 keys (rows 0–3), touch strip (row 4) and six knobs (row 5) in
  // columns 0, 2, 3, 5, 6, 8. The lines listened to, six a page: L1–L3 on the left, L4–L6 on the right,
  // each TALK · LISTEN · ▼ · ▲; the middle column pages. Knobs: program and intercom level.
  'commentator-plus-xl': page('Commentary (Stream Deck + XL)', 9, 6, [
    [[0, 0], onAirTapHold()], [[0, 1], cough()], [[0, 2], intercom()], [[0, 3], airState()],
    [[0, 4], status()], [[0, 5], hear(PROGRAM)], [[0, 6], hear(INTERCOM)],
    ...Array.from({ length: 6 }, (_, i) => {
      const call = line(i + 1);
      const [row, col] = [1 + (i % 3), i < 3 ? 0 : 5];
      return [
        [[row, col], lineTalk(call)], [[row, col + 1], lineListen(call)],
        [[row, col + 2], level(call, -1)], [[row, col + 3], level(call, +1)],
      ];
    }).flat(),
    [[1, 4], pageKey('▲', PREV_PAGE)], [[2, 4], pageKey('PAGE\\n▶', NEXT_PAGE, '14')], [[3, 4], pageKey('▼', NEXT_PAGE)],
    [[4, 0], stripShow(PROGRAM)], [[5, 0], knob(PROGRAM)],
    [[4, 2], stripShow(INTERCOM)], [[5, 2], knob(INTERCOM)],
  ]),
};

// ---- A desk for two (src/duo.ts): a module connection per commentator ----
// Calls on each: 1 PROGRAM (ON AIR), 2 INTERCOM, 3 MIC (level), 4–6 the lines on the current page,
// 7 the page ("1/2"), 8 the commentator's name and state; 9 / 10 = previous / next page. Global mute = COUGH.
// Commentator 1 dark blue, commentator 2 dark amber: just enough to tell the halves apart.
const SEAT_TINT = [0x10203a, 0x33230c];
const SEAT = { program: 1, intercom: 2, mic: 3, firstLine: 4, page: 7, name: 8, prevPage: 9, nextPage: 10 };
const PAGE_LINES = 3;
const seatKeys = (seat) => {
  const c = CONNS[seat];
  // A faint tint per commentator, so each half of the deck reads as theirs; lit states cover it.
  const bg = SEAT_TINT[seat];
  const sv = (name) => v(name, c.label);
  const a = (definitionId, index) => act(definitionId, index, c.id);
  const off = when(`!${sv('IsConnected')}`, { color: DIM, bgcolor: bg });
  const line = (k) => SEAT.firstLine + k;
  return {
    // Tap latches, hold lasts while held (the page's tap/hold logic).
    onAir: button({
      text: 'ON AIR', size: '18', color: DIM, bgcolor: bg,
      down: [a('push_to_talk_start', SEAT.program)], up: [a('push_to_talk_stop', SEAT.program)],
      feedbacks: [when(`!${sv(`Channel${SEAT.program}InputMute`)}`, { color: WHITE, bgcolor: RED }), onAirPaused(c.label), off],
    }),
    cough: button({
      text: 'COUGH', size: '18', color: WHITE, bgcolor: bg,
      // Sent on press and on release: the mic is cut while the key is held.
      down: [a('toggle_global_mute')], up: [a('toggle_global_mute')],
      feedbacks: [when(sv('GlobalMute'), { text: 'MIC CUT', color: WHITE, bgcolor: GREY }), off],
    }),
    intercom: button({
      text: 'INTERCOM', size: '14', color: WHITE, bgcolor: bg,
      down: [a('push_to_talk_start', SEAT.intercom)], up: [a('push_to_talk_stop', SEAT.intercom)],
      feedbacks: [when(`!${sv(`Channel${SEAT.intercom}InputMute`)}`, { color: BLACK, bgcolor: ORANGE }), off],
    }),
    name: button({
      text: sv(`Channel${SEAT.name}Name`), size: '14', color: WHITE, bgcolor: bg,
      feedbacks: [
        when(`!${sv(`Channel${SEAT.intercom}InputMute`)}`, { color: BLACK, bgcolor: ORANGE }),
        when(`!${sv(`Channel${SEAT.program}InputMute`)}`, { color: WHITE, bgcolor: RED }),
        when(sv('GlobalMute'), { color: WHITE, bgcolor: GREY }),
        off,
      ],
    }),
    // The commentator's own page key (the XL has no middle column): next page.
    nextPage: button({
      text: `PAGE\\n${sv(`Channel${SEAT.page}Name`)}`, size: '14', color: WHITE, bgcolor: bg,
      down: [a('toggle_input_mute', SEAT.nextPage)],
      feedbacks: [off],
    }),
    lines: Array.from({ length: PAGE_LINES }, (_, k) => ({
      talk: button({ size: '14', bgcolor: bg, down: [a('toggle_input_mute', line(k))], feedbacks: [fb('GetInputMuteButtonStatus', line(k), undefined, c.id)] }),
      listen: button({ size: '14', bgcolor: bg, down: [a('toggle_output_mute', line(k))], feedbacks: [fb('GetOutputMuteButtonStatus', line(k), undefined, c.id)] }),
      down: button({
        text: `${sv(`Channel${line(k)}Name`)}\\n▼`, size: '7', color: WHITE, bgcolor: bg,
        down: [a('decrease_volume', line(k))], feedbacks: [off],
      }),
      up: button({
        text: `${sv(`Channel${line(k)}Name`)}\\n▲`, size: '7', color: WHITE, bgcolor: bg,
        down: [a('increase_volume', line(k))], feedbacks: [off],
      }),
    })),
    /** Touch strip segment over a knob: display only (a stray touch must do nothing). */
    strip: (call) =>
      button({
        text: sv(`Channel${call}Name`), size: '14', color: WHITE, bgcolor: bg,
        feedbacks: [
          when(sv(`Channel${call}OutputMute`), { color: DIM }),
          ...(call === SEAT.mic ? [when(`!${sv(`Channel${SEAT.program}InputMute`)}`, { color: WHITE, bgcolor: RED }), onAirPaused(c.label)] : []),
          off,
        ],
      }),
    /** Knob: turn = level; press = hear on/off (none on the mic knob). */
    knob: (call) =>
      button({
        text: sv(`Channel${call}Name`), size: '14', bgcolor: bg,
        down: call === SEAT.mic ? [] : [a('toggle_output_mute', call)],
        rotateLeft: [a('decrease_volume', call)],
        rotateRight: [a('increase_volume', call)],
      }),
  };
};
/** One commentator's 4×4 keys from column `col`: ON AIR, COUGH, INTERCOM and `corner`; a row per line below. */
const seatBlock = (seat, col, corner) => {
  const k = seatKeys(seat);
  const grid = [[k.onAir, k.cough, k.intercom, corner(k)], ...k.lines.map((l) => [l.talk, l.listen, l.down, l.up])];
  return grid.flatMap((row, r) => row.map((ctl, i) => [[r, col + i], ctl]));
};
/** A key acting on both commentators' connections. */
const both = (text, index, size = '18') =>
  button({ text, size, color: WHITE, bgcolor: DARK, down: CONNS.map((c) => act('toggle_input_mute', index, c.id)) });
const deskStatus = () =>
  button({
    text: 'DESK\\nnot linked', size: '14', color: WHITE, bgcolor: RED,
    feedbacks: [when(CONNS.map((c) => v('IsConnected', c.label)).join(' && '), { text: 'DESK\\nlinked', color: BLACK, bgcolor: GREEN })],
  });

// Stream Deck XL (8×4): four columns each; the fourth top key pages that commentator's lines.
// No page keys on the XL: each commentator's first three lines.
layouts['commentator-duo-xl'] = page('Commentary for two (XL)', 8, 4, [
  ...seatBlock(0, 0, (k) => k.name),
  ...seatBlock(1, 4, (k) => k.name),
]);
// Stream Deck + XL: four columns each, the middle column pages both; knobs mic, program, intercom each.
layouts['commentator-duo-plus-xl'] = page('Commentary for two (Stream Deck + XL)', 9, 6, [
  ...seatBlock(0, 0, (k) => k.name),
  [[0, 4], deskStatus()],
  [[1, 4], both('▲', SEAT.prevPage)],
  [[2, 4], button({
    text: `PAGE\\n${CONNS.map((c) => v(`Channel${SEAT.page}Name`, c.label)).join('  ')}`, size: '14', color: WHITE, bgcolor: DARK,
    down: CONNS.map((c) => act('toggle_input_mute', SEAT.nextPage, c.id)),
  })],
  [[3, 4], both('▼', SEAT.nextPage)],
  ...seatBlock(1, 5, (k) => k.name),
  ...[0, 1].flatMap((seat) => {
    const k = seatKeys(seat);
    const cols = seat ? [5, 6, 8] : [0, 2, 3];
    return [SEAT.mic, SEAT.program, SEAT.intercom].flatMap((call, i) => [[[4, cols[i]], k.strip(call)], [[5, cols[i]], k.knob(call)]]);
  }),
]);

// ---- Upside down (Companion rotation 180°) ----
// Companion then numbers the rows from the knobs: knobs row 0, strip row 1, keys below. The keys keep
// their order (ON AIR's row next to the knobs) and their columns (commentator 1 stays on the left; the
// + XL's knob columns 0, 2, 3, 5, 6, 8 are the same either way round).
function upsideDown(p, keyRows) {
  const strip = keyRows;
  const knobs = keyRows + 1;
  const row = (r) => (r === knobs ? 0 : r === strip ? 1 : r + 2);
  const controls = {};
  for (const [r, cells] of Object.entries(p.controls)) controls[row(Number(r))] = cells;
  return { ...p, name: `${p.name}, 180°`, controls };
}
layouts['commentator-plus-xl-180'] = upsideDown(layouts['commentator-plus-xl'], 4);
layouts['commentator-duo-plus-xl-180'] = upsideDown(layouts['commentator-duo-plus-xl'], 4);
layouts['commentator-plus-180'] = upsideDown(layouts['commentator-plus'], 2);

// ---- Every layout at a fixed page, and the switch page ----
const DECK_PAGES = [
  [91, 'commentator-plus-xl', 'SD+ XL\\n0°'],
  [92, 'commentator-plus-xl-180', 'SD+ XL\\n180°'],
  [93, 'commentator-duo-plus-xl', 'SD+ XL\\nduo 0°'],
  [94, 'commentator-duo-plus-xl-180', 'SD+ XL\\nduo 180°'],
  [95, 'commentator-plus', 'SD+\\n0°'],
  [96, 'commentator-plus-180', 'SD+\\n180°'],
  [97, 'commentator-xl', 'XL'],
  [98, 'commentator-duo-xl', 'XL\\nduo'],
];
const SWITCH_PAGE = 90;
/** Companion's "Surface: Set by index to page" (export v7 options; Companion upgrades them on import). */
const setPage = (pageNumber) => ({
  type: 'action',
  id: id(),
  connectionId: 'internal',
  definitionId: 'set_page_byindex',
  options: { controller: 0, controller_from_variable: false, controller_variable: '', page: pageNumber, page_from_variable: false, page_variable: '' },
});
const switchPage = page('Commentary: Stream Deck layouts (switch page)', 8, 4, DECK_PAGES.map(([n, , text], k) => [[0, k], button({ text, size: '14', color: WHITE, bgcolor: DARK, down: [setPage(n)] })]));

const instance = (c, sortOrder) => ({ instance_type: 'eyevinn-intercom', label: c.label, enabled: true, config: { host: '127.0.0.1', port: c.port }, lastUpgradeIndex: -1, sortOrder });

for (const [file, p] of Object.entries(layouts)) {
  // The desk-for-two pages bring both connections; the others one.
  const conns = file.startsWith('commentator-duo') ? CONNS : CONNS.slice(0, 1);
  const instances = Object.fromEntries(conns.map((c, i) => [c.id, instance(c, i)]));
  const doc = { version: 7, type: 'page', page: p, instances, oldPageNumber: 1 };
  const out = path.join(HERE, `${file}.companionconfig`);
  fs.writeFileSync(out, zlib.gzipSync(JSON.stringify(doc)));
  const cells = Object.values(p.controls).reduce((a, row) => a + Object.keys(row).length, 0);
  console.log(`${path.relative(process.cwd(), out)}: "${p.name}", ${cells} controls`);
}

{
  const pages = { [SWITCH_PAGE]: switchPage, ...Object.fromEntries(DECK_PAGES.map(([n, file]) => [n, layouts[file]])) };
  const instances = Object.fromEntries(CONNS.map((c, i) => [c.id, instance(c, i)]));
  const out = path.join(HERE, 'commentary-decks.companionconfig');
  fs.writeFileSync(out, zlib.gzipSync(JSON.stringify({ version: 7, type: 'full', pages, instances })));
  console.log(`${path.relative(process.cwd(), out)}: pages ${Object.keys(pages).join(', ')}`);
}
