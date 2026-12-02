// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { AudioEngine, AudioState } from '../src/audio-engine';
import { connectOpenIntercomModule, connectOpenIntercomSeat } from '../src/companion-oi';
import { Controls } from '../src/controls';

/** Just enough of AudioEngine: state in, state out, change listeners. */
function fakeEngine(initial: Partial<AudioState> = {}) {
  let state = {
    programOn: false, armedLines: [], listenLines: [], talkLines: [], cough: false,
    programReturnLevel: 1, intercomReturnLevel: 1, sidetoneLevel: 0, duckDb: -15, ...initial,
  } as AudioState;
  const listeners = new Set<(s: AudioState) => void>();
  const engine = {
    getState: () => structuredClone(state),
    update: (patch: Partial<AudioState>) => {
      state = { ...state, ...patch };
      listeners.forEach((fn) => fn(state));
    },
    onChange: (fn: (s: AudioState) => void) => (listeners.add(fn), () => listeners.delete(fn)),
  };
  return { engine: engine as unknown as AudioEngine, state: () => state };
}

/** The module's side of the WebSocket. */
class FakeSocket {
  static last: FakeSocket;
  static OPEN = 1;
  readyState = 1;
  sent: { type: string; globalMute: boolean; numberOfCalls: number; calls: { index: number; lineName: string; isInputMuted: boolean; isOutputMuted: boolean; isSomeoneSpeaking: boolean }[] }[] = [];
  onopen?: () => void;
  onmessage?: (ev: { data: string }) => void;
  onclose?: () => void;
  constructor(readonly url: string) {
    FakeSocket.last = this;
    queueMicrotask(() => this.onopen?.());
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.onclose?.();
  }
  /** The module sends an action, as when a Stream Deck key is pressed. */
  action(action: string, index?: number) {
    this.onmessage?.({ data: JSON.stringify({ action, index }) });
  }
  get state() {
    return this.sent.at(-1)!;
  }
}

describe('Stream Deck through the Open Intercom Companion module', () => {
  beforeEach(() => {
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('WebSocket', FakeSocket);
  });
  afterEach(() => vi.unstubAllGlobals());

  async function setup(initial: Partial<AudioState> = {}, more: string[] = []) {
    const { engine, state } = fakeEngine(initial);
    const controls = new Controls(engine);
    const lines = [
      { id: '7', name: 'commentator1', speaking: false },
      { id: '8', name: 'producer', speaking: true },
      ...more.map((name, i) => ({ id: String(20 + i), name, speaking: false })),
    ];
    const conn = connectOpenIntercomModule({ url: 'ws://localhost:12345', engine, controls, productionName: 'show', lines: () => lines, onStatus: () => {} });
    await new Promise((r) => setTimeout(r, 0));
    return { engine, state, controls, ws: FakeSocket.last, conn };
  }

  test('reports PROGRAM, INTERCOM and the lines listened to as calls 1, 2, 3…, with levels in the names', async () => {
    const { ws, conn } = await setup({ listenLines: ['7', '8'], lineLevels: { '7': 0.7 } });
    expect(ws.url).toBe('ws://localhost:12345');
    expect(ws.state.type).toBe('CALLS_STATE_UPDATE');
    expect(ws.state.numberOfCalls).toBe(4);
    expect(ws.state.calls.map((c) => [c.index, c.lineName])).toEqual([
      [1, 'PROGRAM\\n100%'],
      [2, 'INTERCOM\\n100%'],
      [3, 'commentator1\\n70%'],
      [4, 'producer\\n100%'],
    ]);
    expect(ws.state.calls[0].isInputMuted).toBe(true); // off air
    expect(ws.state.calls[3].isSomeoneSpeaking).toBe(true);
    conn.stop();
  });

  test('call 1: toggle = ON AIR, output mute = program not heard, volume = program level', async () => {
    const { ws, state, conn } = await setup();
    ws.action('toggle_input_mute', 1);
    expect(state().programOn).toBe(true);
    expect(ws.state.calls[0].isInputMuted).toBe(false);
    ws.action('toggle_output_mute', 1);
    expect(state().programMuted).toBe(true);
    expect(ws.state.calls[0].lineName).toBe('PROGRAM\\nmuted');
    ws.action('decrease_volume', 1);
    ws.action('decrease_volume', 1);
    expect(state().programReturnLevel).toBe(0.9);
    conn.stop();
  });

  test('call 1 push-to-talk: a hold is on air only while held, a tap latches', async () => {
    const { ws, state, conn } = await setup();
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValue(1000);
    ws.action('push_to_talk_start', 1);
    expect(state().programOn).toBe(true);
    now.mockReturnValue(3000); // held 2 s
    ws.action('push_to_talk_stop', 1);
    expect(state().programOn).toBe(false);
    now.mockReturnValue(4000);
    ws.action('push_to_talk_start', 1);
    now.mockReturnValue(4100); // tap
    ws.action('push_to_talk_stop', 1);
    expect(state().programOn).toBe(true);
    now.mockRestore();
    conn.stop();
  });

  test('call 2 = INTERCOM to the joined lines; lines: talk, LISTEN and level per line', async () => {
    const { ws, state, conn } = await setup({ armedLines: ['8'], listenLines: ['7', '8'] });
    ws.action('toggle_input_mute', 2); // INTERCOM is momentary: a toggle does nothing
    expect(state().talkLines).toEqual([]);
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValue(1000);
    ws.action('push_to_talk_start', 2);
    expect(state().talkLines).toEqual(['8']);
    expect(ws.state.calls[1].isInputMuted).toBe(false);
    now.mockReturnValue(1050); // a quick tap does not latch
    ws.action('push_to_talk_stop', 2);
    expect(state().talkLines).toEqual([]);
    now.mockRestore();
    ws.action('toggle_input_mute', 3); // talk on commentator1 directly
    expect(state().talkLines).toEqual(['7']);
    ws.action('increase_volume', 3);
    expect(state().lineLevels).toEqual({ '7': 1.05 });
    expect(ws.state.calls[2].lineName).toBe('commentator1\\n105%');
    ws.action('toggle_output_mute', 4); // LISTEN off on producer: it leaves the deck, and you no longer talk to it
    expect(state().listenLines).toEqual(['7']);
    expect(state().armedLines).toEqual([]);
    expect(ws.state.numberOfCalls).toBe(3);
    conn.stop();
  });

  test('six lines a page: calls 9 / 10 page back and on, only through the lines listened to', async () => {
    const more = ['director', 'graphics', 'camera', 'sound', 'studio', 'guest'];
    const heard = ['7', '8', '20', '21', '22', '23', '24', '25'];
    const { ws, conn } = await setup({ listenLines: heard }, more);
    const names = () => ws.state.calls.slice(2).map((c) => c.lineName.split('\\n')[0]);
    expect(names()).toEqual(['commentator1', 'producer', 'director', 'graphics', 'camera', 'sound']);
    ws.action('toggle_input_mute', 10);
    expect(names()).toEqual(['studio', 'guest']);
    expect(ws.state.numberOfCalls).toBe(4);
    ws.action('toggle_input_mute', 10); // past the last page: back to the first
    expect(names()[0]).toBe('commentator1');
    ws.action('toggle_input_mute', 9); // and back from the first to the last
    expect(names()).toEqual(['studio', 'guest']);
    conn.stop();
  });

  test('global mute = COUGH: a key sending it on press and release coughs while held', async () => {
    const { ws, state, conn } = await setup();
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValue(0);
    ws.action('toggle_global_mute');
    expect(state().cough).toBe(true);
    expect(ws.state.globalMute).toBe(true);
    now.mockReturnValue(2000);
    ws.action('toggle_global_mute');
    expect(state().cough).toBe(false);
    now.mockRestore();
    conn.stop();
  });

  test('a second browser on the module is reported as busy', async () => {
    const statuses: string[] = [];
    const { engine } = fakeEngine();
    const conn = connectOpenIntercomModule({ url: 'ws://x', engine, controls: new Controls(engine), productionName: '', lines: () => [], onStatus: (s) => statuses.push(s) });
    await new Promise((r) => setTimeout(r, 0));
    FakeSocket.last.onmessage?.({ data: JSON.stringify({ type: 'error', statusCode: 409, message: 'Only one browser' }) });
    expect(statuses.at(-1)).toBe('busy');
    conn.stop();
  });
});

describe('Stream Deck for two commentators at one desk: a module connection each', () => {
  beforeEach(() => {
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('WebSocket', FakeSocket);
  });
  afterEach(() => vi.unstubAllGlobals());

  const LINES = ['commentator1', 'producer', 'director', 'commentator2', 'graphics'].map((name, i) => ({ id: String(i + 1), name, speaking: name === 'producer' }));

  /** One commentator; `heard` = the lines they listen to. */
  async function setupSeat(heard: string[]) {
    const { engine, state } = fakeEngine({ armedLines: ['1'], listenLines: heard });
    const controls = new Controls(engine);
    const conn = connectOpenIntercomSeat({ url: 'ws://localhost:12346', name: 'Ben', engine, controls, lines: () => LINES, productionName: 'show', onStatus: () => {} });
    await new Promise((r) => setTimeout(r, 0));
    const ws = FakeSocket.last;
    const names = () => ws.state.calls.map((c) => c.lineName);
    return { engine, state, controls, ws, conn, names };
  }

  test('calls: PROGRAM, INTERCOM, MIC, three heard lines, page, name; only heard lines are on the deck', async () => {
    const { ws, conn, names } = await setupSeat(['1', '3']);
    expect(ws.url).toBe('ws://localhost:12346');
    expect(ws.state.numberOfCalls).toBe(8);
    expect(names()).toEqual(['PROGRAM\\n100%', 'INTERCOM\\n100%', 'MIC\\n100%', 'commentator1\\n100%', 'director\\n100%', '', '1/1', 'Ben\\noff air']);
    expect(ws.state.calls.map((c) => c.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    conn.stop();
  });

  test('three lines a page: ▼ (call 10) shows lines 4–6, ▲ (call 9) goes back, and the page key (call 7) moves on', async () => {
    const { ws, conn, names } = await setupSeat(['1', '2', '3', '4', '5']);
    expect(names().slice(3, 7)).toEqual(['commentator1\\n100%', 'producer\\n100%', 'director\\n100%', '1/2']);
    expect(ws.state.calls[4].isSomeoneSpeaking).toBe(true);
    ws.action('toggle_input_mute', 10);
    expect(names().slice(3, 7)).toEqual(['commentator2\\n100%', 'graphics\\n100%', '', '2/2']);
    ws.action('toggle_input_mute', 9);
    expect(names()[6]).toBe('1/2');
    ws.action('toggle_input_mute', 7);
    expect(names()[6]).toBe('2/2');
    ws.action('toggle_input_mute', 10); // past the last page: back to the first
    expect(names()[6]).toBe('1/2');
    conn.stop();
  });

  test('keys on a page act on the line shown there; LISTEN off takes the line off the deck', async () => {
    const { ws, state, conn, names } = await setupSeat(['1', '2', '3', '4']);
    ws.action('toggle_input_mute', 10); // page 2: commentator2
    ws.action('toggle_input_mute', 4); // talk to commentator2
    expect(state().talkLines).toEqual(['4']);
    ws.action('increase_volume', 4);
    expect(state().lineLevels).toEqual({ '4': 1.05 });
    ws.action('toggle_output_mute', 4); // stop listening: talk ends, the line leaves the deck, page 2 is gone
    expect(state().talkLines).toEqual([]);
    expect(state().listenLines).toEqual(['1', '2', '3']);
    expect(names().slice(3, 7)).toEqual(['commentator1\\n100%', 'producer\\n100%', 'director\\n100%', '1/1']);
    conn.stop();
  });

  test('ON AIR, COUGH (global mute) and the mic knob act on this commentator', async () => {
    const { ws, state, conn, names } = await setupSeat(['1']);
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValue(1000);
    ws.action('push_to_talk_start', 1);
    now.mockReturnValue(1100); // tap: latches
    ws.action('push_to_talk_stop', 1);
    expect(state().programOn).toBe(true);
    expect(names()[7]).toBe('Ben\\nON AIR');
    expect(ws.state.calls[0].isSomeoneSpeaking).toBe(false);
    ws.action('toggle_global_mute');
    expect(state().cough).toBe(true);
    expect(ws.state.globalMute).toBe(true);
    expect(names()[7]).toBe('Ben\\nMIC CUT');
    // ON AIR stays latched but is held off air: the deck dims its ON AIR key.
    expect(ws.state.calls[0].isInputMuted).toBe(true);
    expect(ws.state.calls[0].isSomeoneSpeaking).toBe(true);
    now.mockReturnValue(1150); // even a quick tap ends the cough on release
    ws.action('toggle_global_mute');
    expect(state().cough).toBe(false);
    expect(ws.state.calls[0].isSomeoneSpeaking).toBe(false);
    expect(ws.state.calls[0].isInputMuted).toBe(false);
    ws.action('increase_volume', 3);
    expect(state().micLevel).toBe(1.05);
    expect(names()[2]).toBe('MIC\\n105%');
    now.mockRestore();
    conn.stop();
  });
});
