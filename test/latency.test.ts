// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, test } from 'vitest';
import { Readings, readQr } from '../src/latency';
import { qrPayload } from '../src/time-picture';

describe('/latency: reading the Time picture', () => {
  test('a Time QR code: delay = capture time − QR time; the sender’s NTP state comes along', () => {
    const t = 1793532213000;
    const r = readQr(qrPayload(t, true, 7), t + 420);
    expect(r).toEqual({ latency: 420, seq: 7, synced: true });
    expect(readQr(qrPayload(t, false, 8), t + 100)?.synced).toBe(false);
  });

  test('the app’s codes: a timestamp in seconds is taken as seconds; other codes are ignored', () => {
    expect(readQr(JSON.stringify({ type: 'video-latency-test', timestamp: 1793532213.5 }), 1793532213800)?.latency).toBeCloseTo(300);
    expect(readQr('https://example.com', 0)).toBeNull();
    expect(readQr(JSON.stringify({ type: 'something-else', timestamp: 1 }), 0)).toBeNull();
    expect(readQr(JSON.stringify({ type: 'video-latency-test' }), 0)).toBeNull();
  });

  test('a frame seen twice counts once (the first, earliest sighting); median, min and max', () => {
    const readings = new Readings();
    const at = (seq: number, latency: number) => readings.add({ latency, seq, synced: true });
    expect(at(1, 300)).toBe(true);
    expect(at(1, 340)).toBe(false); // the same frame again, later
    at(2, 310);
    at(3, 900); // one slow outlier
    at(4, 305);
    at(5, 295);
    expect(readings.count).toBe(5);
    expect(readings.stats()).toEqual({ median: 305, min: 295, max: 900 });
  });

  test('only the last readings count; codes from a sender without NTP time are counted', () => {
    const readings = new Readings(3);
    [100, 200, 300, 400].forEach((latency, seq) => readings.add({ latency, seq, synced: seq !== 0 }));
    expect(readings.stats()).toEqual({ median: 300, min: 200, max: 400 });
    expect(readings.unsynced).toBe(1);
    readings.clear();
    expect(readings.stats()).toBeNull();
  });
});
