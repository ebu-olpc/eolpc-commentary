// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { deckHealth, describeLink, gatewayHealth, gradeLink, srtHealth, webrtcHealth, worstGrade } from '../src/health';

/** A stand-in RTCPeerConnection whose getStats returns the given reports. */
const fakePc = (state: string, reports: () => Record<string, unknown>[]) =>
  ({ connectionState: state, getStats: async () => new Map(reports().map((r) => [r.id as string, r])) }) as unknown as RTCPeerConnection;

describe('connection health', () => {
  it('grades a connection by its state, loss, round trip and jitter', () => {
    expect(gradeLink({ state: 'connected', rttMs: 40, lossPct: 0, jitterMs: 5 })).toBe('ok');
    expect(gradeLink({ state: 'connected', lossPct: 1.5 })).toBe('warn');
    expect(gradeLink({ state: 'connected', lossPct: 6 })).toBe('bad');
    expect(gradeLink({ state: 'running', rttMs: 400 })).toBe('warn');
    expect(gradeLink({ state: 'connected', jitterMs: 120 })).toBe('bad');
    expect(gradeLink({ state: 'connecting' })).toBe('warn');
    expect(gradeLink({ state: 'failed' })).toBe('bad');
    expect(gradeLink({ state: 'reconnecting' })).toBe('bad');
    expect(gradeLink({ state: 'not connected' })).toBe('off');
  });

  it('the worst grade of those in use; off only when nothing is', () => {
    expect(worstGrade(['ok', 'off', 'warn'])).toBe('warn');
    expect(worstGrade(['ok', 'bad', 'warn'])).toBe('bad');
    expect(worstGrade(['off', 'off'])).toBe('off');
    expect(worstGrade([])).toBe('off');
  });

  it('measures a WebRTC connection: selected pair round trip, loss over the last interval, audio jitter', async () => {
    let received = 1000;
    let lost = 0;
    const pc = fakePc('connected', () => [
      { id: 'T', type: 'transport', selectedCandidatePairId: 'P1' },
      { id: 'P1', type: 'candidate-pair', currentRoundTripTime: 0.042, nominated: true, state: 'succeeded' },
      { id: 'P2', type: 'candidate-pair', currentRoundTripTime: 0.5 },
      { id: 'A', type: 'inbound-rtp', kind: 'audio', packetsReceived: received, packetsLost: lost, jitter: 0.008 },
    ]);
    const first = await webrtcHealth('Program', pc);
    expect(first).toMatchObject({ name: 'Program', state: 'connected', rttMs: 42, lossPct: 0, jitterMs: 8, grade: 'ok' });
    // 100 more packets, 10 of them lost: 10 % in this interval, though under 1 % since the start.
    received += 90;
    lost += 10;
    const second = await webrtcHealth('Program', pc);
    expect(second.lossPct).toBe(10);
    expect(second.grade).toBe('bad');
    expect(describeLink(second)).toBe('connected · 42 ms · 10 % lost · jitter 8 ms');
  });

  it('a sending connection takes the loss the far end reports', async () => {
    const pc = fakePc('connected', () => [{ id: 'R', type: 'remote-inbound-rtp', kind: 'audio', fractionLost: 0.02, roundTripTime: 0.12, jitter: 0.004 }]);
    expect(await webrtcHealth('Commentary', pc)).toMatchObject({ rttMs: 120, lossPct: 2, jitterMs: 4, grade: 'warn' });
    expect(await webrtcHealth('Commentary', undefined)).toMatchObject({ grade: 'off', state: 'not connected' });
  });

  it('SRT links from Local commentary, gateway legs and the Stream Deck', async () => {
    expect(srtHealth('Incoming', { state: 'running', error: null, restarts: 2, fps: 50, speed: 1 })).toMatchObject({ grade: 'ok', note: '50 fps, speed 1×, reconnects 2' });
    expect(srtHealth('Incoming', { state: 'running', error: null, restarts: 0, slow: true }).grade).toBe('warn');
    expect(srtHealth('Commentary', { state: 'reconnecting', error: 'Connection refused', restarts: 3 })).toMatchObject({ grade: 'bad', note: 'reconnects 3, Connection refused' });
    expect(srtHealth('PGM', undefined).grade).toBe('off');
    expect(await gatewayHealth('Incoming', { state: 'reconnecting', error: 'gw has no signal for it yet (HTTP 503)', reconnects: 1 }, undefined)).toMatchObject({ grade: 'bad', note: 'reconnects 1, gw has no signal for it yet (HTTP 503)' });
    expect(deckHealth('Stream Deck', 'connected').grade).toBe('ok');
    expect(deckHealth('Stream Deck', 'off').grade).toBe('off');
    expect(deckHealth('Stream Deck', 'busy').grade).toBe('bad');
  });
});
