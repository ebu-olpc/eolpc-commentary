// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Connection health for the producer's Control (docs/CONTROL-DESIGN.md, step 4):
 * each of a commentator's connections (program in, commentary out, intercom
 * lines, Stream Deck) with a grade, measured on the commentator's page every
 * 2 s while a producer watches.
 */
import type { LegStatus } from './gateway';
import type { ProcessStats } from './local';

/** ok: fine; warn: working but at risk (or still connecting); bad: broken; off: not in use. */
export type Grade = 'ok' | 'warn' | 'bad' | 'off';

export interface LinkHealth {
  name: string;
  grade: Grade;
  state: string;
  rttMs?: number;
  lossPct?: number;
  jitterMs?: number;
  note?: string;
}

export interface Health {
  links: LinkHealth[];
  /** Local commentary's CPU use, %. */
  cpu?: number | null;
  /** The page is in a background tab: the browser slows its timers. */
  hidden?: boolean;
}

/**
 * Where a working connection turns warn / bad. Speech survives 1 % loss well
 * (Opus FEC), 5 % is heard; round trip matters for intercom replies; jitter
 * eats the receive buffer.
 */
export const HEALTH_LIMITS = {
  loss: [1, 5],
  rttMs: [300, 1000],
  jitterMs: [30, 100],
} as const;

const BROKEN = ['failed', 'closed', 'disconnected', 'reconnecting', 'stalled', 'busy'];
const WORKING = ['connected', 'running'];
const OFF = ['not connected', 'off', 'not used'];

export function gradeLink(l: Pick<LinkHealth, 'state' | 'rttMs' | 'lossPct' | 'jitterMs'>): Grade {
  if (BROKEN.includes(l.state)) return 'bad';
  if (OFF.includes(l.state)) return 'off';
  if (!WORKING.includes(l.state)) return 'warn';
  const over = (v: number | undefined, [warn, bad]: readonly [number, number]) => (v === undefined ? 0 : v >= bad ? 2 : v >= warn ? 1 : 0);
  const worstLevel = Math.max(over(l.lossPct, HEALTH_LIMITS.loss), over(l.rttMs, HEALTH_LIMITS.rttMs), over(l.jitterMs, HEALTH_LIMITS.jitterMs));
  return worstLevel === 2 ? 'bad' : worstLevel === 1 ? 'warn' : 'ok';
}

const RANK: Record<Grade, number> = { off: 0, ok: 1, warn: 2, bad: 3 };
/** The worst grade of the connections in use ('off' only when none is). */
export function worstGrade(grades: Grade[]): Grade {
  return grades.reduce<Grade>((w, g) => (RANK[g] > RANK[w] ? g : w), 'off');
}

/** "connected · 42 ms · 0.3 % lost · jitter 8 ms · reconnects 1". */
export function describeLink(l: LinkHealth): string {
  return [
    l.state,
    l.rttMs !== undefined ? `${l.rttMs} ms` : '',
    l.lossPct !== undefined ? `${l.lossPct} % lost` : '',
    l.jitterMs !== undefined ? `jitter ${l.jitterMs} ms` : '',
    l.note ?? '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Packet counts at the last measurement, so loss is over the last 2 s and not since the start. */
const previous = new WeakMap<RTCPeerConnection, { lost: number; received: number }>();

/** A WebRTC connection: its state, round trip, packet loss (received, or reported by the far end) and audio jitter. */
export async function webrtcHealth(name: string, pc: RTCPeerConnection | undefined, note?: string): Promise<LinkHealth> {
  if (!pc) return { name, grade: 'off', state: 'not connected', note };
  const state = pc.connectionState;
  let rtt: number | undefined;
  let pairRtt: number | undefined;
  let selectedPair: string | undefined;
  let jitter: number | undefined;
  let sentLoss: number | undefined;
  let lost = 0;
  let received = 0;
  let inbound = false;
  const pairs = new Map<string, number>();
  const stats = await pc.getStats().catch(() => null);
  stats?.forEach((s) => {
    if (s.type === 'transport' && s.selectedCandidatePairId) selectedPair = s.selectedCandidatePairId;
    if (s.type === 'candidate-pair' && typeof s.currentRoundTripTime === 'number') {
      pairs.set(s.id, s.currentRoundTripTime);
      if (s.nominated && s.state === 'succeeded') pairRtt = s.currentRoundTripTime;
    }
    if (s.type === 'inbound-rtp') {
      inbound = true;
      lost += Math.max(0, s.packetsLost ?? 0);
      received += s.packetsReceived ?? 0;
      if (s.kind === 'audio' && typeof s.jitter === 'number') jitter = Math.max(jitter ?? 0, s.jitter);
    }
    if (s.type === 'remote-inbound-rtp') {
      if (typeof s.fractionLost === 'number') sentLoss = Math.max(sentLoss ?? 0, s.fractionLost * 100);
      if (s.kind === 'audio' && typeof s.jitter === 'number') jitter = Math.max(jitter ?? 0, s.jitter);
      if (typeof s.roundTripTime === 'number') rtt ??= s.roundTripTime;
    }
  });
  rtt = (selectedPair ? pairs.get(selectedPair) : undefined) ?? pairRtt ?? rtt;
  let lossPct = sentLoss;
  if (inbound) {
    const before = previous.get(pc) ?? { lost: 0, received: 0 };
    const dl = lost - before.lost;
    const dr = received - before.received;
    previous.set(pc, { lost, received });
    const recvLoss = dl + dr > 0 ? (dl / (dl + dr)) * 100 : 0;
    lossPct = Math.max(lossPct ?? 0, recvLoss);
  }
  const l: Omit<LinkHealth, 'grade'> = {
    name,
    state,
    rttMs: rtt !== undefined ? Math.round(rtt * 1000) : undefined,
    lossPct: lossPct !== undefined ? Math.round(lossPct * 10) / 10 : undefined,
    jitterMs: jitter !== undefined ? Math.round(jitter * 1000) : undefined,
    note,
  };
  return { ...l, grade: gradeLink(l) };
}

/** An SRT link run by Local commentary: its process state, frame rate, speed and reconnects. */
export function srtHealth(name: string, p: ProcessStats | undefined): LinkHealth {
  if (!p) return { name, grade: 'off', state: 'not used' };
  const note = [
    p.fps ? `${Math.round(p.fps)} fps` : '',
    p.speed ? `speed ${p.speed}×` : '',
    p.restarts > 0 ? `reconnects ${p.restarts}` : '',
    p.slow ? 'this computer is not keeping up' : '',
    p.error && p.state !== 'running' ? p.error : '',
  ]
    .filter(Boolean)
    .join(', ');
  const grade = p.state === 'running' && p.slow ? 'warn' : gradeLink({ state: p.state });
  return { name, grade, state: p.state, note: note || undefined };
}

/** A leg to a WebRTC gateway: measured while it runs, otherwise its state and last error. */
export async function gatewayHealth(name: string, s: LegStatus, pc: RTCPeerConnection | undefined): Promise<LinkHealth> {
  const note = [s.reconnects ? `reconnects ${s.reconnects}` : '', s.error && s.state !== 'running' ? s.error : ''].filter(Boolean).join(', ') || undefined;
  if (s.state === 'running') return webrtcHealth(name, pc, note);
  return { name, grade: gradeLink({ state: s.state }), state: s.state, note };
}

/** The Stream Deck through Companion's Open Intercom module: grey when it isn't connected (many desks have none). */
export function deckHealth(name: string, status: 'connecting' | 'connected' | 'busy' | 'off'): LinkHealth {
  return status === 'connected'
    ? { name, grade: 'ok', state: 'connected' }
    : status === 'busy'
      ? { name, grade: 'bad', state: 'busy', note: 'another browser holds the module' }
      : { name, grade: 'off', state: 'not connected' };
}
