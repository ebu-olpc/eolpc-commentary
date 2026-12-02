// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, test } from 'vitest';
import { AIR_SWITCHES, CONTROL_COMMANDS, LEVEL_LIMITS, cleanPatch, sameOrigin } from '../server/control.mjs';
import { LEVEL_LIMITS as PAGE_LIMITS, SWITCH_KEYS, cleanLevels, describeLevel, describePatch } from '../src/levels.ts';
import { LIMITER, LIMITER_TRIM_DB } from '../src/audio-engine.ts';

describe("producer's Control: what a producer may change", () => {
  test('the server and the page use the same levels and ranges', () => {
    expect(PAGE_LIMITS).toEqual(LEVEL_LIMITS);
  });

  test('a level patch keeps only known levels, numbers, clamped; nothing left is null', () => {
    expect(cleanPatch({ micLevel: 5, sidetoneLevel: -1, duckDb: -60, programReturnLevel: 0.8 })).toEqual({ micLevel: 2, sidetoneLevel: 0, duckDb: -40, programReturnLevel: 0.8 });
    expect(cleanPatch({ programOn: true, onAir: true, micLevel: '1', otherLevel: NaN })).toBeNull();
    expect(cleanPatch(null)).toBeNull();
    // The page checks again, the same way.
    expect(cleanLevels({ micLevel: 5, programOn: true })).toEqual({ micLevel: 2 });
  });

  test('the air switches: limiter and low cut, true or false only, the same on both sides', () => {
    expect(AIR_SWITCHES).toEqual(SWITCH_KEYS);
    expect(cleanPatch({ airLimiter: false, airLowCut: true })).toEqual({ airLimiter: false, airLowCut: true });
    expect(cleanPatch({ airLimiter: 'off', airLowCut: 0 })).toBeNull();
    expect(cleanLevels({ airLimiter: false, airLowCut: 1 })).toEqual({ airLimiter: false });
    expect(describePatch({ micLevel: 0.5, airLimiter: false })).toBe('microphone to 50 %, limiter on air off');
  });

  test("the limiter's trim takes off Web Audio's make-up gain (−1.71 dB at −3 dB / 20:1, measured in Edge)", () => {
    expect(LIMITER).toMatchObject({ thresholdDb: -3, ratio: 20 });
    expect(LIMITER_TRIM_DB).toBeCloseTo(-1.71, 2);
  });

  test('off air and cough only: never on air', () => {
    expect([...CONTROL_COMMANDS].sort()).toEqual(['cough/down', 'cough/up', 'mode/off']);
  });

  test('only from this server’s own pages', () => {
    const req = (origin, host = 'commentary.example') => ({ headers: { origin, host } });
    expect(sameOrigin(req('https://commentary.example'))).toBe(true);
    expect(sameOrigin(req('http://127.0.0.1:8080', '127.0.0.1:8080'))).toBe(true);
    expect(sameOrigin(req('https://evil.example'))).toBe(false);
    expect(sameOrigin(req(undefined))).toBe(false);
    expect(sameOrigin(req('not a url'))).toBe(false);
  });

  test('what the commentator is told', () => {
    expect(describeLevel('programReturnLevel', 0.8)).toBe('program level to 80 %');
    expect(describeLevel('duckDb', -15)).toBe('program duck during intercom to -15 dB');
  });
});
