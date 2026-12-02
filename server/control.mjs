// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * The producer's Control (docs/CONTROL-DESIGN.md): what a producer may change
 * on a commentator's page, checked here before it is passed on.
 *
 * The same ranges are in src/levels.ts (the page checks again); a test keeps
 * the two equal.
 */

/** Levels a producer may set, with their ranges. */
export const LEVEL_LIMITS = {
  micLevel: [0, 2],
  programReturnLevel: [0, 2],
  intercomReturnLevel: [0, 2],
  sidetoneLevel: [0, 1],
  otherLevel: [0, 1],
  duckDb: [-40, 0],
};

/** On/off settings of the air feed a producer may set (src/levels.ts SWITCH_KEYS). */
export const AIR_SWITCHES = ['airLimiter', 'airLowCut'];

/** Commands a producer may send: off air and cough only, never on air (decided 2026-11-09). */
export const CONTROL_COMMANDS = new Set(['mode/off', 'cough/down', 'cough/up']);

/** A level patch with only known levels, numbers, clamped to their range, and the air switches as booleans; null if nothing is left. */
export function cleanPatch(patch) {
  if (!patch || typeof patch !== 'object') return null;
  const out = {};
  for (const [key, [min, max]] of Object.entries(LEVEL_LIMITS)) {
    const v = patch[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    out[key] = Math.min(max, Math.max(min, v));
  }
  for (const key of AIR_SWITCHES) if (typeof patch[key] === 'boolean') out[key] = patch[key];
  return Object.keys(out).length ? out : null;
}

/** Whether a WebSocket upgrade comes from this server's own pages (Origin's host = the Host header). */
export function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}
