// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Sound device kinds and their level profiles (docs/CONTROL-DESIGN.md, step 2).
 * A mixer such as a RØDECaster or an Elgato Wave XLR makes sidetone and the
 * partner's voice in its own headphone mixes, so the page adds none; a plain
 * USB headset or sound card needs both from the page.
 *
 * A profile is applied once per device (the microphone's and headphones'
 * names): the commentator's and producer's later changes then stay.
 */
import type { Levels } from './levels';

export type DeviceKind = 'rodecaster' | 'wave' | 'other';

export const KIND_NAMES: Record<DeviceKind, string> = {
  rodecaster: 'RØDECaster',
  wave: 'Elgato Wave',
  other: 'USB headset or sound card',
};

/** The kind from the microphone's and headphones' names (the microphone decides when they differ). */
export function detectKind(mic: string, headphones = ''): DeviceKind {
  const kindOf = (label: string): DeviceKind | null =>
    /r(ø|o|Ø|O)decaster/i.test(label) ? 'rodecaster' : /\bwave\b|elgato/i.test(label) ? 'wave' : null;
  return kindOf(mic) ?? kindOf(headphones) ?? 'other';
}

/** The levels a kind starts with; `duo`: a desk for two (hearing the partner). */
export function profileFor(kind: DeviceKind, duo: boolean): Levels {
  if (kind === 'other') return { sidetoneLevel: 0.25, ...(duo ? { otherLevel: 0.8 } : {}) };
  return { sidetoneLevel: 0, ...(duo ? { otherLevel: 0 } : {}) };
}

/** "sidetone 25 %, hear partner 80 %": what a profile sets, for the toast. */
export function describeProfile(p: Levels, partner?: string): string {
  const parts: string[] = [];
  if (p.sidetoneLevel !== undefined) parts.push(`sidetone ${Math.round(p.sidetoneLevel * 100)} %`);
  if (p.otherLevel !== undefined) parts.push(`hear ${partner ?? 'partner'} ${Math.round(p.otherLevel * 100)} %`);
  return parts.join(', ');
}

/**
 * The profile to apply now, or null when these devices already had theirs.
 * `lastKey` is what was stored the last time; returns the key to store.
 */
export function profileToApply(mic: string, headphones: string, duo: boolean, lastKey: string): { kind: DeviceKind; key: string; levels: Levels } | null {
  const kind = detectKind(mic, headphones);
  const key = `${kind}|${mic}|${headphones}|${duo ? 'duo' : 'single'}`;
  if (key === lastKey) return null;
  return { kind, key, levels: profileFor(kind, duo) };
}
