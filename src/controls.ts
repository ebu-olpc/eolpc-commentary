// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { isOnAir, modeOf, type AudioEngine, type AudioState } from './audio-engine';
import type { Health } from './health';
import { cleanLevels, levelsOf, peakDb, type Levels } from './levels';

/**
 * Commands (also accepted from Companion via the bridge):
 *   talk/toggle, mode/talk, mode/off        program (on air) latch
 *   talkback/down|up                        INTERCOM: talk to the selected lines while held
 *   line/<id>/talk                         join a line (orange; you also hear it) / leave it
 *   line/<id>/listen                        hear / stop hearing a line, joined or not (green);
 *                                             stopping also stops talking to it
 *   line/<id>/toggle|down|up                talk on one line directly, whatever is selected
 *
 * You never talk to a line you don't hear: talking turns LISTEN on, and LISTEN off ends talking.
 *   cough/down|up                           mic cut while held
 *
 * INTERCOM and COUGH are momentary only (never latched): a key that is let go
 * always puts the commentator back where they were, e.g. on air.
 */
export type Command = string;

export const LINE_COMMAND = /^line\/(\d+)\/(toggle|down|up|talk|listen)$/;

/** A key held longer than this is momentary; a shorter press toggles the latch. */
const TAP_MS = 350;
/** Key of the INTERCOM button in the latch/hold sets. */
const PTT = 'ptt';

export class Controls {
  private readonly latched = new Set<string>();
  private readonly held = new Set<string>();
  private readonly pressedAt = new Map<string, number>();

  constructor(private readonly engine: AudioEngine) {}

  run(command: Command): void {
    const line = command.match(LINE_COMMAND);
    if (line) {
      const [, id, action] = line;
      if (action === 'talk') return this.toggleJoined(id);
      if (action === 'listen') return this.toggleListen(id);
      return this.keyAction(id, action as 'toggle' | 'down' | 'up');
    }

    const s = this.engine.getState();
    switch (command) {
      case 'talk/toggle':
        return this.setProgram(!s.programOn);
      case 'mode/talk':
        return this.setProgram(true);
      case 'mode/off':
        return this.setProgram(false);
      case 'talkback/down':
        return this.keyAction(PTT, 'down');
      case 'talkback/up':
        return this.keyAction(PTT, 'up');
      case 'cough/down':
        return this.engine.update({ cough: true });
      case 'cough/up':
        return this.engine.update({ cough: false });
    }
  }

  /** Going on or off air also ends latched direct line talk, so the result is unambiguous. */
  private setProgram(on: boolean): void {
    this.latched.clear();
    this.engine.update({ programOn: on, talkLines: this.talkLines() });
  }

  /** LISTEN off on a joined line leaves it: no talking to a line you don't hear. */
  private toggleListen(lineId: string): void {
    const s = this.engine.getState();
    const without = (list: string[]) => list.filter((id) => id !== lineId);
    if (!s.listenLines.includes(lineId)) return this.engine.update({ listenLines: [...s.listenLines, lineId] });
    this.latched.delete(lineId);
    this.held.delete(lineId);
    this.engine.update({ listenLines: without(s.listenLines), armedLines: without(s.armedLines) });
    this.engine.update({ talkLines: this.talkLines() });
  }

  /** Joining a line also turns LISTEN on; leaving it turns both off. */
  private toggleJoined(lineId: string): void {
    const s = this.engine.getState();
    const joined = s.armedLines.includes(lineId);
    const without = (list: string[]) => list.filter((id) => id !== lineId);
    this.engine.update({
      armedLines: joined ? without(s.armedLines) : [...s.armedLines, lineId],
      listenLines: joined ? without(s.listenLines) : [...without(s.listenLines), lineId],
    });
    this.engine.update({ talkLines: this.talkLines() });
  }

  /** Forgets a line that no longer exists or could not be joined. */
  dropLine(lineId: string): void {
    const s = this.engine.getState();
    const without = (list: string[]) => list.filter((id) => id !== lineId);
    this.latched.delete(lineId);
    this.held.delete(lineId);
    this.engine.update({ armedLines: without(s.armedLines), listenLines: without(s.listenLines) });
    this.engine.update({ talkLines: this.talkLines() });
  }

  private keyAction(key: string, action: 'toggle' | 'down' | 'up'): void {
    if (key === 'cough') return this.run(`cough/${action}`);
    if (action === 'toggle') {
      if (this.latched.has(key)) this.latched.delete(key);
      else this.latched.add(key);
    } else if (action === 'down') {
      this.held.add(key);
    } else {
      this.held.delete(key);
    }
    // Talking to a line directly turns LISTEN on for it.
    const listen = this.engine.getState().listenLines;
    if (key !== PTT && (this.latched.has(key) || this.held.has(key)) && !listen.includes(key)) {
      this.engine.update({ listenLines: [...listen, key] });
    }
    this.engine.update({ talkLines: this.talkLines() });
  }

  /** INTERCOM talks to the selected lines; a line keyed directly is added. */
  private talkLines(): string[] {
    const active = new Set([...this.latched, ...this.held]);
    const lines = active.has(PTT) ? [...this.engine.getState().armedLines] : [];
    for (const key of active) if (key !== PTT) lines.push(key);
    // Never to a line that isn't heard.
    const listen = new Set(this.engine.getState().listenLines);
    return [...new Set(lines)].filter((id) => listen.has(id));
  }

  /** INTERCOM is held down. */
  get intercomOn(): boolean {
    return this.held.has(PTT);
  }

  /**
   * Key press and release. 'intercom' and 'cough' are momentary: they act only
   * while held. A line id (talk on that line directly) is tap/hold: releasing
   * after a short tap toggles its latch, releasing after a hold just stops.
   */
  press(key: string): void {
    this.pressedAt.set(key, performance.now());
    this.keyAction(key === 'intercom' ? PTT : key, 'down');
  }

  release(key: string): void {
    const t = this.pressedAt.get(key);
    if (t === undefined) return;
    this.pressedAt.delete(key);
    const k = key === 'intercom' ? PTT : key;
    if (k !== PTT && k !== 'cough' && performance.now() - t < TAP_MS) this.keyAction(k, 'toggle');
    this.keyAction(k, 'up');
  }

  /** Releases everything held, e.g. when the window loses focus mid-press. */
  releaseAll(): void {
    for (const key of [...this.pressedAt.keys()]) {
      this.pressedAt.delete(key);
      this.keyAction(key === 'intercom' ? PTT : key, 'up');
    }
  }
}

/**
 * Keyboard map (works with Stream Deck hotkeys and USB foot pedals that emit
 * keystrokes):
 *   F1             toggle TALK (on/off air)
 *   F2 / F3        hold for INTERCOM to the selected lines
 *   1–9            join / leave line 1–9 (TALK)
 *   Shift + 1–9    listen / stop listening to line 1–9
 *   Space / F4     hold for cough
 */
export function bindKeyboard(controls: Controls, lineKey: (index: number) => string | undefined): void {
  const isTyping = (e: KeyboardEvent) =>
    e.target instanceof HTMLInputElement ||
    e.target instanceof HTMLSelectElement ||
    e.target instanceof HTMLTextAreaElement;
  const down = new Map<string, () => void>();

  window.addEventListener('keydown', (e) => {
    if (isTyping(e) || e.repeat || down.has(e.code)) return;
    let release: (() => void) | undefined;
    if (e.code === 'F1') controls.run('talk/toggle');
    else if (e.code === 'F2') {
      controls.press('intercom');
      release = () => controls.release('intercom');
    } else if (e.code === 'F3') {
      controls.run('talkback/down');
      release = () => controls.run('talkback/up');
    } else if (e.code === 'F4' || e.code === 'Space') {
      controls.run('cough/down');
      release = () => controls.run('cough/up');
    } else if (/^Digit[1-9]$/.test(e.code)) {
      const id = lineKey(Number(e.code.slice(5)) - 1);
      if (!id) return;
      controls.run(`line/${id}/${e.shiftKey ? 'listen' : 'talk'}`);
    } else return;
    e.preventDefault();
    down.set(e.code, release ?? (() => undefined));
  });

  window.addEventListener('keyup', (e) => {
    const release = down.get(e.code);
    if (!release) return;
    down.delete(e.code);
    release();
  });

  // Never leave the mic cut or talkback stuck if the window loses focus mid-press.
  window.addEventListener('blur', () => {
    down.forEach((release) => release());
    down.clear();
    controls.releaseAll();
  });
}

/** What the producer's Control may do on this page (docs/CONTROL-DESIGN.md). */
export interface ControlHooks {
  /** About this commentator for the producer: name, devices, desk for two… Sent when it changes. */
  info?: () => Record<string, unknown>;
  /** The producer set levels (already checked and clamped); default: applied to the engine. */
  onSet?: (levels: Levels) => void;
  /** The producer took this commentator off air or held their cough (after it is done). */
  onCommand?: (command: string) => void;
  /** This commentator's connections, measured every 2 s while a producer watches (health.ts). */
  health?: () => Promise<Health>;
}

/** Meters while a producer watches: 4 a second, each the peak of the samples taken since the last. */
const METER_MS = 250;
const METER_SAMPLE_MS = 50;
const HEALTH_MS = 2000;

/**
 * Connects to the Companion bridge and keeps it informed of state for button
 * feedback (and for the producer page). `extra` adds page state, such as
 * whether the program is running; call `report()` when it changes.
 * `onStopped` runs when the producer stops the production. `control`: the
 * producer's Control: levels and devices go up with the state, meters while a
 * producer watches, and their changes come down.
 */
export function connectBridge(
  bridgeUrl: string,
  position: string,
  controls: Controls,
  engine: AudioEngine,
  onStatus: (connected: boolean) => void,
  extra: () => Record<string, string | boolean> = () => ({}),
  onStopped: () => void = () => {},
  control: ControlHooks = {},
): { stop: () => void; report: () => void } {
  let ws: WebSocket | undefined;
  let stopped = false;
  let retry: number | undefined;
  let meterTimer: number | undefined;
  let healthTimer: number | undefined;
  // Sent again only when they change.
  let lastLevels = '';
  let lastInfo = '';
  const send = (msg: unknown) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));
  // Peak meters: sampled every 50 ms, and the highest since the last report sent; one
  // snapshot every 250 ms would miss most syllables (and the gaps would read as silence).
  const watch = (on: boolean) => {
    window.clearInterval(meterTimer);
    window.clearInterval(healthTimer);
    meterTimer = undefined;
    healthTimer = undefined;
    if (!on) return;
    // Connection health every 2 s (and at once), measured only while someone watches.
    const sendHealth = async () => {
      const health = await control.health?.().catch(() => null);
      if (health) send({ type: 'health', health: { ...health, hidden: document.hidden } });
    };
    if (control.health) {
      void sendHealth();
      healthTimer = window.setInterval(() => void sendHealth(), HEALTH_MS);
    }
    // limit: the most the air limiter turned the commentary down in that time, in dB (≤ 0).
    const empty = () => ({ mic: -100, program: -100, intercom: -100, limit: 0 });
    let peak = empty();
    let samples = 0;
    meterTimer = window.setInterval(() => {
      peak = {
        mic: Math.max(peak.mic, peakDb(engine.micAnalyser)),
        program: Math.max(peak.program, peakDb(engine.programAnalyser)),
        intercom: Math.max(peak.intercom, peakDb(engine.intercomAnalyser)),
        limit: Math.min(peak.limit, Math.round(engine.limiting * 10) / 10),
      };
      if (++samples * METER_SAMPLE_MS < METER_MS) return;
      send({ type: 'meters', meters: peak });
      peak = empty();
      samples = 0;
    }, METER_SAMPLE_MS);
  };

  const url = new URL(bridgeUrl);
  url.pathname = '/ws';
  url.searchParams.set('position', position);

  const report = (state: AudioState) => {
    if (ws?.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: 'state',
        state: {
          mode: modeOf(state),
          cough: state.cough,
          onAir: isOnAir(state),
          intercom: controls.intercomOn,
          talkLines: state.talkLines.join(','),
          armedLines: state.armedLines.join(','),
          listenLines: state.listenLines.join(','),
          ...extra(),
        },
      }),
    );
    const levels = JSON.stringify(levelsOf(state));
    if (levels !== lastLevels) {
      lastLevels = levels;
      send({ type: 'levels', levels: JSON.parse(levels) });
    }
    const info = JSON.stringify(control.info?.() ?? {});
    if (info !== lastInfo) {
      lastInfo = info;
      send({ type: 'info', info: JSON.parse(info) });
    }
  };

  const open = () => {
    ws = new WebSocket(url);
    ws.onopen = () => {
      onStatus(true);
      lastLevels = '';
      lastInfo = '';
      report(engine.getState());
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === 'command') {
          // From the producer's Control only off air and cough (the server allows no more, and neither does the page).
          if (msg.by === 'producer' && !['mode/off', 'cough/down', 'cough/up'].includes(msg.command)) return;
          controls.run(String(msg.command));
          if (msg.by === 'producer') control.onCommand?.(String(msg.command));
        }
        if (msg.type === 'set') {
          const levels = cleanLevels(msg.patch);
          if (Object.keys(levels).length) (control.onSet ?? ((l: Levels) => engine.update(l)))(levels);
        }
        if (msg.type === 'watch') watch(!!msg.on);
        if (msg.type === 'stopped') onStopped();
      } catch {
        /* ignore malformed */
      }
    };
    ws.onclose = () => {
      onStatus(false);
      watch(false);
      if (!stopped) retry = window.setTimeout(open, 2000);
    };
  };

  const unsubscribe = engine.onChange(report);
  open();
  return {
    stop: () => {
      stopped = true;
      window.clearTimeout(retry);
      watch(false);
      unsubscribe();
      ws?.close();
    },
    report: () => report(engine.getState()),
  };
}
