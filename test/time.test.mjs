// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import dgram from 'node:dgram';
import { afterEach, describe, expect, test } from 'vitest';
import { createNtpClock, sntp } from '../server/ntp.mjs';
import { qrPayload, timeText } from '../src/time-picture.ts';

const NTP_EPOCH = 2208988800;

/** A stand-in NTP server whose clock is `skewMs` ahead of this computer's. */
function fakeNtp(skewMs) {
  const server = dgram.createSocket('udp4');
  server.on('message', (msg, from) => {
    const reply = Buffer.alloc(48);
    reply[0] = 0x24; // leap 0, version 4, mode 4 (server)
    reply[1] = 1; // stratum 1
    const put = (offset, ms) => {
      const t = ms / 1000 + NTP_EPOCH;
      reply.writeUInt32BE(Math.floor(t), offset);
      reply.writeUInt32BE(Math.floor((t % 1) * 2 ** 32), offset + 4);
    };
    put(32, Date.now() + skewMs); // received
    put(40, Date.now() + skewMs); // sent
    server.send(reply, from.port, from.address);
  });
  return new Promise((resolve) => server.bind(0, '127.0.0.1', () => resolve({ port: server.address().port, close: () => server.close() })));
}

describe('Finnish time: the server’s NTP clock', () => {
  let ntp;
  afterEach(() => {
    ntp?.close();
    ntp = null;
  });

  test('one query reads the offset of a server 1.5 s ahead', async () => {
    ntp = await fakeNtp(1500);
    const r = await sntp('127.0.0.1', { port: ntp.port });
    expect(Math.abs(r.offset - 1500)).toBeLessThan(20);
    expect(r.rtt).toBeGreaterThanOrEqual(0);
  });

  test('the clock follows the server and /time reports where its time comes from', async () => {
    ntp = await fakeNtp(-250);
    const clock = createNtpClock({ servers: ['127.0.0.1'], port: ntp.port, tries: 3 });
    expect(clock.status().synced).toBe(false);
    expect(await clock.sync()).toBe(true);
    const s = clock.status();
    expect(s.synced).toBe(true);
    expect(s.source).toBe('127.0.0.1');
    expect(Math.abs(s.offsetMs + 250)).toBeLessThan(20);
    expect(Math.abs(clock.now() - (Date.now() - 250))).toBeLessThan(20);
  });

  test('no answer: this computer’s clock, and /time says it is not synced', async () => {
    const clock = createNtpClock({ servers: ['127.0.0.1'], port: 9, tries: 1 });
    expect(await clock.sync()).toBe(false);
    expect(clock.status()).toMatchObject({ synced: false, source: 'server clock', offsetMs: 0 });
  });
});

describe('the Time picture’s QR code and clock text', () => {
  test('the QR code carries the video-latency app’s JSON', () => {
    const j = JSON.parse(qrPayload(1793532213553.7, true, 42));
    expect(j).toEqual({ type: 'video-latency-test', timestamp: 1793532214000 - 446, synced: true, seq: 42, mode: 'ntp-matched' });
  });

  test('HH:MM:SS:ms in Finnish time, summer and winter', () => {
    expect(timeText(Date.UTC(2026, 9, 31, 10, 4, 5, 7))).toBe('12:04:05:007'); // EET, UTC+2
    expect(timeText(Date.UTC(2026, 6, 1, 21, 59, 59, 999))).toBe('00:59:59:999'); // EEST, UTC+3
  });
});
