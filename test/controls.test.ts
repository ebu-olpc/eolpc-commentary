// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, test } from 'vitest';
import { isOnAir, isOnAirPaused, type AudioEngine, type AudioState } from '../src/audio-engine';
import { Controls } from '../src/controls';

/** Just enough of AudioEngine for Controls: state in, state out. */
function fakeEngine(initial: Partial<AudioState> = {}) {
  let state = {
    programOn: false, armedLines: [], listenLines: [], talkLines: [], cough: false,
    programReturnLevel: 1, intercomReturnLevel: 1, sidetoneLevel: 0, duckDb: -15, ...initial,
  } as AudioState;
  const engine = {
    getState: () => structuredClone(state),
    update: (patch: Partial<AudioState>) => (state = { ...state, ...patch }),
    onChange: () => () => undefined,
  };
  return { engine: engine as unknown as AudioEngine, state: () => state };
}

describe('intercom controls', () => {
  test('TALK joins a line and turns LISTEN on; pressing it again leaves', () => {
    const { engine, state } = fakeEngine();
    const c = new Controls(engine);
    c.run('line/1/talk');
    expect(state().armedLines).toEqual(['1']);
    expect(state().listenLines).toEqual(['1']);
    c.run('line/1/talk');
    expect(state().armedLines).toEqual([]);
    expect(state().listenLines).toEqual([]);
  });

  test('LISTEN alone hears a line without joining it; LISTEN off on a joined line also stops talking to it', () => {
    const { engine, state } = fakeEngine();
    const c = new Controls(engine);
    c.run('line/2/listen');
    expect(state().listenLines).toEqual(['2']);
    expect(state().armedLines).toEqual([]);
    c.run('line/2/talk'); // the listener joins; LISTEN stays on once
    expect(state().armedLines).toEqual(['2']);
    expect(state().listenLines).toEqual(['2']);
    c.run('talkback/down');
    expect(state().talkLines).toEqual(['2']);
    c.run('line/2/listen'); // no talking to a line you don't hear
    expect(state().listenLines).toEqual([]);
    expect(state().armedLines).toEqual([]);
    expect(state().talkLines).toEqual([]);
  });

  test('talking to a line directly turns LISTEN on; LISTEN off ends it', () => {
    const { engine, state } = fakeEngine();
    const c = new Controls(engine);
    c.run('line/3/toggle');
    expect(state().talkLines).toEqual(['3']);
    expect(state().listenLines).toEqual(['3']);
    c.run('line/3/listen');
    expect(state().talkLines).toEqual([]);
    expect(state().listenLines).toEqual([]);
    c.run('line/3/listen'); // listening again does not start talking again
    expect(state().talkLines).toEqual([]);
  });

  test('INTERCOM talks to the joined lines, and follows joins and leaves while down', () => {
    const { engine, state } = fakeEngine();
    const c = new Controls(engine);
    c.run('line/1/talk');
    c.run('talkback/down');
    expect(state().talkLines).toEqual(['1']);
    expect(c.intercomOn).toBe(true);
    c.run('line/2/talk');
    expect(state().talkLines).toEqual(['1', '2']);
    c.run('line/1/talk');
    expect(state().talkLines).toEqual(['2']);
    c.run('talkback/up');
    expect(state().talkLines).toEqual([]);
    expect(c.intercomOn).toBe(false);
  });

  test('nothing joined: INTERCOM talks to nobody', () => {
    const { engine, state } = fakeEngine();
    const c = new Controls(engine);
    c.run('talkback/down');
    expect(state().talkLines).toEqual([]);
  });

  test('INTERCOM is momentary: a quick tap does not latch, and the old toggle commands do nothing', () => {
    const { engine, state } = fakeEngine({ programOn: true });
    const c = new Controls(engine);
    c.run('line/1/talk');
    c.press('intercom');
    expect(state().talkLines).toEqual(['1']);
    c.release('intercom'); // released at once: a tap
    expect(state().talkLines).toEqual([]);
    expect(c.intercomOn).toBe(false);
    c.run('intercom/toggle');
    c.run('mode/intercom');
    expect(state().talkLines).toEqual([]);
    expect(state().programOn).toBe(true); // back on air
  });

  test('a direct line key talks on that line only while held', () => {
    const { engine, state } = fakeEngine();
    const c = new Controls(engine);
    c.run('line/4/down');
    expect(state().talkLines).toEqual(['4']);
    c.run('line/4/up');
    expect(state().talkLines).toEqual([]);
  });

  test('a dropped line stops talking and is forgotten', () => {
    const { engine, state } = fakeEngine();
    const c = new Controls(engine);
    c.run('line/3/talk');
    c.run('talkback/down');
    c.dropLine('3');
    expect(state()).toMatchObject({ armedLines: [], listenLines: [], talkLines: [] });
  });

  test('ON AIR stays latched while INTERCOM is held: off air meanwhile (TALK dimmed), back on air on release', () => {
    const { engine, state } = fakeEngine();
    const c = new Controls(engine);
    c.run('line/1/talk');
    c.run('talk/toggle');
    expect(isOnAir(state())).toBe(true);
    c.run('talkback/down');
    expect(state().programOn).toBe(true);
    expect(isOnAir(state())).toBe(false);
    expect(isOnAirPaused(state())).toBe(true);
    c.run('talkback/up');
    expect(isOnAir(state())).toBe(true);
    expect(isOnAirPaused(state())).toBe(false);
  });

  test('COUGH is momentary: a quick tap does not latch, and cough/toggle does nothing', () => {
    const { engine, state } = fakeEngine({ programOn: true });
    const c = new Controls(engine);
    c.run('cough/down');
    expect(state().cough).toBe(true);
    expect(isOnAirPaused(state())).toBe(true);
    c.run('cough/up');
    expect(state().cough).toBe(false);
    c.press('cough');
    c.release('cough'); // a tap
    expect(state().cough).toBe(false);
    c.run('cough/toggle');
    expect(state().cough).toBe(false);
    expect(isOnAir(state())).toBe(true);
  });
});
