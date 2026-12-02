// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * The levels a producer's Control may change on this page, with their ranges
 * and names (docs/CONTROL-DESIGN.md). The server checks the same ranges
 * (server/control.mjs); a test keeps the two equal.
 */
import type { AudioState } from './audio-engine';

export type LevelKey = 'micLevel' | 'programReturnLevel' | 'intercomReturnLevel' | 'sidetoneLevel' | 'otherLevel' | 'duckDb';
/** On/off settings of the air feed (not set = on). */
export type SwitchKey = 'airLimiter' | 'airLowCut';
export type Levels = Partial<Pick<AudioState, LevelKey | SwitchKey>>;

export const SWITCH_KEYS: SwitchKey[] = ['airLimiter', 'airLowCut'];
export const SWITCH_NAMES: Record<SwitchKey, string> = {
  airLimiter: 'limiter on air',
  airLowCut: 'low cut on air',
};

export const LEVEL_LIMITS: Record<LevelKey, [number, number]> = {
  micLevel: [0, 2],
  programReturnLevel: [0, 2],
  intercomReturnLevel: [0, 2],
  sidetoneLevel: [0, 1],
  otherLevel: [0, 1],
  duckDb: [-40, 0],
};

export const LEVEL_NAMES: Record<LevelKey, string> = {
  micLevel: 'microphone',
  programReturnLevel: 'program level',
  intercomReturnLevel: 'intercom level',
  sidetoneLevel: 'sidetone',
  otherLevel: 'level of your partner',
  duckDb: 'program duck during intercom',
};

/** Only known levels, numbers, clamped to their range; and the switches, true or false. */
export function cleanLevels(patch: unknown): Levels {
  const out: Levels = {};
  if (!patch || typeof patch !== 'object') return out;
  for (const key of Object.keys(LEVEL_LIMITS) as LevelKey[]) {
    const v = (patch as Record<string, unknown>)[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const [min, max] = LEVEL_LIMITS[key];
    out[key] = Math.min(max, Math.max(min, v));
  }
  for (const key of SWITCH_KEYS) {
    const v = (patch as Record<string, unknown>)[key];
    if (typeof v === 'boolean') out[key] = v;
  }
  return out;
}

/** The levels of a state, for reporting. */
export function levelsOf(s: AudioState): Levels {
  return {
    micLevel: s.micLevel ?? 1,
    programReturnLevel: s.programReturnLevel,
    intercomReturnLevel: s.intercomReturnLevel,
    sidetoneLevel: s.sidetoneLevel,
    otherLevel: s.otherLevel ?? 0,
    duckDb: s.duckDb,
    airLimiter: s.airLimiter ?? true,
    airLowCut: s.airLowCut ?? true,
  };
}

/** "the program level to 80 %", "program duck during intercom to −15 dB", "the limiter on air off". */
export function describeLevel(key: LevelKey | SwitchKey, value: number | boolean): string {
  if (typeof value === 'boolean') return `${SWITCH_NAMES[key as SwitchKey]} ${value ? 'on' : 'off'}`;
  return `${LEVEL_NAMES[key as LevelKey]} to ${key === 'duckDb' ? `${Math.round(value)} dB` : `${Math.round(value * 100)} %`}`;
}

/** What a producer's patch changed, for the commentator: "microphone to 50 %, limiter on air off". */
export function describePatch(patch: Levels): string {
  return (Object.entries(patch) as [LevelKey | SwitchKey, number | boolean][]).map(([k, v]) => describeLevel(k, v)).join(', ');
}

/** Peak level of an analyser, in dBFS (−100 for silence). */
export function peakDb(a: AnalyserNode): number {
  const buf = new Float32Array(a.fftSize);
  a.getFloatTimeDomainData(buf);
  let peak = 0;
  for (const x of buf) peak = Math.max(peak, Math.abs(x));
  return peak > 0 ? Math.max(-100, Math.round(20 * Math.log10(peak))) : -100;
}
