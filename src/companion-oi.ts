// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Stream Deck through Bitfocus Companion's "Eyevinn: Open Intercom" module.
 *
 * That module runs a WebSocket server (ws://127.0.0.1:12345 here) for
 * the Open Intercom web app; this page connects to it the same way, so the
 * module's keys, line names and mute/speaking feedback work with the
 * commentator desk. It accepts one browser at a time.
 *
 * The module's "calls" here, one commentator:
 *   1  PROGRAM   input mute = off air · toggle = ON AIR · push-to-talk = on air (tap latches, hold = while held)
 *                output mute = program not heard · volume = program return level
 *                isSomeoneSpeaking = ON AIR is on but held off air by INTERCOM or COUGH (key shown dimmed)
 *   2  INTERCOM  to the joined lines while push-to-talk is held (momentary only; toggle does nothing)
 *                output mute = intercom not heard · volume = intercom return level
 *   3–8          six of the lines this commentator listens to (own line first), a page at a time:
 *                toggle = talk on the line · push-to-talk = tap latches, hold = while held ·
 *                output mute = LISTEN off (the line leaves the deck) · volume = that line's level
 *   9 / 10       any action = previous / next page of lines (the module passes indexes up to 10)
 *   global mute  COUGH: mic cut while held (the key sends it on press and on release)
 *
 * Two commentators at one desk (connectOpenIntercomSeat): the module twice in
 * Companion, one connection per commentator (ports 12345 and 12346), each:
 *   1  PROGRAM · 2 INTERCOM   as above
 *   3  MIC        volume = microphone level (name: "MIC", level)
 *   4–6           three of the lines this commentator listens to, a page at a time
 *                 (page 1 = the first three, page 2 = the next three, …), as calls 3–8 above
 *   7  PAGE       name = "n/m"; toggle = next page
 *   8  NAME       name = the commentator and their state (ON AIR, MIC CUT, INTERCOM)
 *   9 / 10        any action = previous / next page (the module passes indexes up to 10)
 *   global mute   COUGH
 * The module defines variables and key feedbacks for 8 calls only, hence the pages.
 *
 * The module only keeps names and mute states, so each name carries its level
 * on a second line ("producer\\n70%", Companion's line break), for keys and the Stream Deck + touch strip.
 */
import { isOnAir, isOnAirPaused, type AudioEngine, type AudioState } from './audio-engine';
import type { Controls } from './controls';

// Companion runs on the same computer; its module connections listen on loopback only.
export const OI_DEFAULT_URL = 'ws://127.0.0.1:12345';
/** The module has variables for 8 calls: PROGRAM, INTERCOM and 6 lines (a page of them). */
export const OI_MAX_LINES = 6;
const PREV_PAGE = 9;
const NEXT_PAGE = 10;

/**
 * The lines a commentator listens to, a page at a time. A line that stops being
 * heard leaves the deck; a page that no longer exists is never shown.
 */
function heardPages(engine: AudioEngine, lines: () => OiLine[], perPage: number) {
  let page = 0;
  const heard = () => {
    const s = engine.getState();
    return lines().filter((l) => s.listenLines.includes(l.id) || s.talkLines.includes(l.id));
  };
  const count = () => Math.max(1, Math.ceil(heard().length / perPage));
  const current = () => {
    page = Math.min(page, count() - 1);
    return heard().slice(page * perPage, (page + 1) * perPage);
  };
  return {
    current,
    label: () => `${Math.min(page, count() - 1) + 1}/${count()}`,
    /** Past the last page back to the first, and the other way round. */
    turn: (by: number) => (page = (Math.min(page, count() - 1) + by + count()) % count()),
  };
}
const STEP = 0.05;
const MAX_LEVEL = 2;

export interface OiLine {
  id: string;
  name: string;
  speaking: boolean;
}

export type OiStatus = 'connecting' | 'connected' | 'busy' | 'off';

interface Call {
  callId: string;
  index: number;
  isInputMuted: boolean;
  isOutputMuted: boolean;
  volume: number;
  productionId: string;
  productionName: string;
  lineId: string;
  lineName: string;
  isSomeoneSpeaking: boolean;
}

// A line break in Companion key text: backslash-n, as typed in Companion itself.
const BR = '\\n';
const pct = (level: number) => `${Math.round(level * 100)}%`;
const clamp = (v: number) => Math.round(Math.min(MAX_LEVEL, Math.max(0, v)) * 100) / 100;

/**
 * The WebSocket to the module: sends the calls whenever they change, hands its
 * actions over, and keeps reconnecting (Companion may start later, or another
 * browser may let go of the module).
 */
function moduleConnection(o: {
  url: string;
  engines: AudioEngine[];
  state: () => { globalMute: boolean; calls: Call[] };
  handle: (action: string, index: number) => void;
  onStatus: (status: OiStatus, detail?: string) => void;
}): { stop: () => void; report: () => void } {
  let ws: WebSocket | undefined;
  let stopped = false;
  let retry: number | undefined;
  let busy = false;

  let last = '';
  const report = () => {
    if (ws?.readyState !== WebSocket.OPEN) return;
    const { globalMute, calls } = o.state();
    const msg = JSON.stringify({ type: 'CALLS_STATE_UPDATE', globalMute, numberOfCalls: calls.length, calls });
    if (msg === last) return;
    last = msg;
    ws.send(msg);
  };

  const onMessage = (msg: { type?: string; action?: string; index?: number; statusCode?: number; message?: string }) => {
    if (msg.type === 'error') {
      // Another browser (e.g. the Open Intercom web app) holds the module.
      busy = msg.statusCode === 409;
      o.onStatus(busy ? 'busy' : 'off', msg.message);
      return;
    }
    if (msg.action) o.handle(msg.action, Number(msg.index ?? 0));
    report();
  };

  const open = () => {
    if (stopped) return;
    o.onStatus('connecting');
    try {
      ws = new WebSocket(o.url);
    } catch (err) {
      o.onStatus('off', (err as Error).message);
      return;
    }
    ws.onopen = () => {
      busy = false;
      last = '';
      o.onStatus('connected');
      report();
    };
    ws.onmessage = (ev) => {
      try {
        onMessage(JSON.parse(String(ev.data)));
      } catch {
        /* ignore malformed */
      }
    };
    ws.onclose = () => {
      if (!busy) o.onStatus('off');
      if (!stopped) retry = window.setTimeout(open, busy ? 10_000 : 3000);
    };
  };

  const unsubscribe = o.engines.map((e) => e.onChange(() => report()));
  // Who is speaking changes without the engine changing; unchanged state is not resent.
  const tick = window.setInterval(report, 1000);
  open();
  return {
    stop: () => {
      stopped = true;
      window.clearTimeout(retry);
      window.clearInterval(tick);
      unsubscribe.forEach((u) => u());
      ws?.close();
    },
    report,
  };
}

const base = (productionName: string) => ({ productionId: '', productionName });

/** A call for an intercom line: talk on it, LISTEN, its level. */
function lineCall(l: OiLine, index: number, s: AudioState, productionName: string, prefix = ''): Call {
  const level = s.lineLevels?.[l.id] ?? 1;
  const hearing = s.listenLines.includes(l.id) || s.talkLines.includes(l.id);
  return {
    ...base(productionName),
    callId: `${prefix}line-${l.id}`,
    index,
    lineId: l.id,
    lineName: `${l.name}${BR}${hearing ? pct(level) : 'off'}`,
    isInputMuted: !s.talkLines.includes(l.id),
    isOutputMuted: !hearing,
    volume: level,
    isSomeoneSpeaking: l.speaking,
  };
}

function programCall(s: AudioState, index: number, productionName: string, prefix = ''): Call {
  return {
    ...base(productionName),
    callId: `${prefix}program`,
    index,
    lineId: `${prefix}program`,
    lineName: `PROGRAM${BR}${s.programMuted ? 'muted' : pct(s.programReturnLevel)}`,
    isInputMuted: !isOnAir(s),
    isOutputMuted: !!s.programMuted,
    volume: s.programReturnLevel,
    // The deck's ON AIR keys read this to show "on air, held off by INTERCOM / COUGH" dimmed.
    isSomeoneSpeaking: isOnAirPaused(s),
  };
}

function intercomCall(s: AudioState, controls: Controls, index: number, productionName: string, prefix = ''): Call {
  return {
    ...base(productionName),
    callId: `${prefix}intercom`,
    index,
    lineId: `${prefix}intercom`,
    lineName: `INTERCOM${BR}${s.intercomMuted ? 'muted' : pct(s.intercomReturnLevel)}`,
    isInputMuted: !controls.intercomOn,
    isOutputMuted: !!s.intercomMuted,
    volume: s.intercomReturnLevel,
    isSomeoneSpeaking: false,
  };
}

/** Actions on an intercom line's call. */
function lineAction(action: string, line: OiLine, engine: AudioEngine, controls: Controls): void {
  const s = engine.getState();
  const change = (delta: number) => engine.update({ lineLevels: { ...s.lineLevels, [line.id]: clamp((s.lineLevels?.[line.id] ?? 1) + delta) } });
  if (action === 'toggle_input_mute') controls.run(`line/${line.id}/toggle`);
  else if (action === 'push_to_talk_start') controls.press(line.id);
  else if (action === 'push_to_talk_stop') controls.release(line.id);
  else if (action === 'toggle_output_mute') controls.run(`line/${line.id}/listen`);
  else if (action === 'increase_volume') change(STEP);
  else if (action === 'decrease_volume') change(-STEP);
}

/** Actions on the INTERCOM call. */
function intercomAction(action: string, engine: AudioEngine, controls: Controls): void {
  const s = engine.getState();
  // INTERCOM is momentary only: a toggle (one action per press) can't say when the key is let go.
  if (action === 'push_to_talk_start') controls.press('intercom');
  else if (action === 'push_to_talk_stop') controls.release('intercom');
  else if (action === 'toggle_output_mute') engine.update({ intercomMuted: !s.intercomMuted });
  else if (action === 'increase_volume') engine.update({ intercomReturnLevel: clamp(s.intercomReturnLevel + STEP) });
  else if (action === 'decrease_volume') engine.update({ intercomReturnLevel: clamp(s.intercomReturnLevel - STEP) });
}

/** PROGRAM (call 1) and COUGH (global mute) for one commentator, shared by both mappings. */
function programAndCough(engine: AudioEngine, controls: Controls) {
  // PROGRAM push-to-talk: tap latches on air, hold is on air while held.
  let programPress: { at: number; wasOn: boolean } | null = null;
  // COUGH arrives as one toggle per press and per release.
  let coughDown = false;
  return {
    cough: () => {
      // The COUGH key sends the global mute on press and again on release.
      if (coughDown) controls.release('cough');
      else controls.press('cough');
      coughDown = !coughDown;
    },
    program: (action: string) => {
      const s = engine.getState();
      switch (action) {
        case 'toggle_input_mute':
          return controls.run('talk/toggle');
        case 'push_to_talk_start':
          programPress = { at: performance.now(), wasOn: s.programOn };
          if (!s.programOn) controls.run('mode/talk');
          return;
        case 'push_to_talk_stop':
          if (programPress) {
            // A short tap toggles (on stays on, on goes off); a hold ends where it started.
            const tap = performance.now() - programPress.at < 350;
            if (tap ? programPress.wasOn : !programPress.wasOn) controls.run('mode/off');
            programPress = null;
          }
          return;
        case 'toggle_output_mute':
          return engine.update({ programMuted: !s.programMuted });
        case 'increase_volume':
          return engine.update({ programReturnLevel: clamp(s.programReturnLevel + STEP) });
        case 'decrease_volume':
          return engine.update({ programReturnLevel: clamp(s.programReturnLevel - STEP) });
      }
    },
  };
}

export function connectOpenIntercomModule(opts: {
  url: string;
  engine: AudioEngine;
  controls: Controls;
  productionName: string;
  /** All the intercom lines in key order (own line first); the deck shows those listened to. */
  lines: () => OiLine[];
  onStatus: (status: OiStatus, detail?: string) => void;
}): { stop: () => void; report: () => void } {
  const { engine, controls, productionName } = opts;
  const keys = programAndCough(engine, controls);
  const pages = heardPages(engine, opts.lines, OI_MAX_LINES);

  return moduleConnection({
    url: opts.url,
    engines: [engine],
    onStatus: opts.onStatus,
    state: () => {
      const s = engine.getState();
      const lines = pages.current();
      return {
        globalMute: s.cough,
        calls: [programCall(s, 1, productionName), intercomCall(s, controls, 2, productionName), ...lines.map((l, i) => lineCall(l, i + 3, s, productionName))],
      };
    },
    handle: (action, index) => {
      if (action === 'toggle_global_mute') return keys.cough();
      if (index === 1) return keys.program(action);
      if (index === 2) return intercomAction(action, engine, controls);
      if (index === PREV_PAGE) return void pages.turn(-1);
      if (index === NEXT_PAGE) return void pages.turn(1);
      if (index >= 3) {
        const line = pages.current()[index - 3];
        if (line) lineAction(action, line, engine, controls);
      }
    },
  });
}

/** Lines per page at a desk for two (calls 4–6). */
export const SEAT_PAGE_LINES = 3;
export const SEAT_CALLS = { program: 1, intercom: 2, mic: 3, firstLine: 4, page: 7, name: 8, prevPage: PREV_PAGE, nextPage: NEXT_PAGE } as const;

/**
 * One commentator at a desk for two, on a module connection of their own (see
 * the top of this file). The lines on the deck are the ones they listen to, in
 * the production's order, three per page.
 */
export function connectOpenIntercomSeat(opts: {
  url: string;
  name: string;
  engine: AudioEngine;
  controls: Controls;
  /** All the production's intercom lines in order; the deck shows those listened to. */
  lines: () => OiLine[];
  productionName: string;
  onStatus: (status: OiStatus, detail?: string) => void;
}): { stop: () => void; report: () => void } {
  const { engine, controls, productionName } = opts;
  const keys = programAndCough(engine, controls);
  const pages = heardPages(engine, opts.lines, SEAT_PAGE_LINES);
  const plain = (index: number, id: string, name: string, extra: Partial<Call> = {}): Call => ({
    ...base(productionName),
    callId: id,
    index,
    lineId: id,
    lineName: name,
    isInputMuted: true,
    isOutputMuted: false,
    volume: 1,
    isSomeoneSpeaking: false,
    ...extra,
  });

  return moduleConnection({
    url: opts.url,
    engines: [engine],
    onStatus: opts.onStatus,
    state: () => {
      const s = engine.getState();
      const lines = pages.current();
      const state = s.cough ? 'MIC CUT' : isOnAir(s) ? 'ON AIR' : controls.intercomOn ? 'INTERCOM' : 'off air';
      return {
        globalMute: s.cough,
        calls: [
          programCall(s, SEAT_CALLS.program, productionName),
          intercomCall(s, controls, SEAT_CALLS.intercom, productionName),
          plain(SEAT_CALLS.mic, 'mic', `MIC${BR}${pct(s.micLevel ?? 1)}`, { volume: s.micLevel ?? 1, isOutputMuted: s.cough }),
          ...Array.from({ length: SEAT_PAGE_LINES }, (_, i) =>
            lines[i]
              ? lineCall(lines[i], SEAT_CALLS.firstLine + i, s, productionName)
              : plain(SEAT_CALLS.firstLine + i, `empty-${i}`, '', { isOutputMuted: true }),
          ),
          plain(SEAT_CALLS.page, 'page', pages.label()),
          plain(SEAT_CALLS.name, 'name', `${opts.name}${BR}${state}`, { isInputMuted: !isOnAir(s), isOutputMuted: s.cough }),
        ],
      };
    },
    handle: (action, index) => {
      const s = engine.getState();
      if (action === 'toggle_global_mute') return keys.cough();
      if (index === SEAT_CALLS.program) return keys.program(action);
      if (index === SEAT_CALLS.intercom) return intercomAction(action, engine, controls);
      if (index === SEAT_CALLS.mic) {
        if (action === 'increase_volume') engine.update({ micLevel: clamp((s.micLevel ?? 1) + STEP) });
        else if (action === 'decrease_volume') engine.update({ micLevel: clamp((s.micLevel ?? 1) - STEP) });
        return;
      }
      if (index >= SEAT_CALLS.firstLine && index < SEAT_CALLS.firstLine + SEAT_PAGE_LINES) {
        const line = pages.current()[index - SEAT_CALLS.firstLine];
        if (line) lineAction(action, line, engine, controls);
        return;
      }
      // Page keys: one action per press (a key's release sends nothing to these).
      if (index === SEAT_CALLS.prevPage) pages.turn(-1);
      else if (index === SEAT_CALLS.nextPage || index === SEAT_CALLS.page) pages.turn(1);
    },
  });
}
