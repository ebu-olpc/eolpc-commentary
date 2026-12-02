// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * The server's clock, corrected by NTP against Finnish time servers (VTT MIKES,
 * the national time reference, and the Finnish pool). Pages can't speak NTP, so
 * they sync to /time instead (round trip halved, like NTP), which reports this
 * clock: the Time picture's QR code and its HH:MM:SS:ms then show Finnish time.
 *
 * SNTP over UDP 123: each server is asked a few times and the answer with the
 * shortest round trip wins. Repeated every NTP_INTERVAL_MS; a failed round
 * keeps the last offset. Never synced (UDP 123 blocked): the server's own clock,
 * and /time says so.
 */
import dgram from 'node:dgram';

const NTP_EPOCH = 2208988800; // seconds from 1900 to 1970
export const DEFAULT_NTP_SERVERS = ['time1.mikes.fi', 'time2.mikes.fi', 'fi.pool.ntp.org'];

/** One SNTP query; resolves {offset, rtt} in ms, or null. */
export function sntp(host, { port = 123, timeoutMs = 2000 } = {}) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const packet = Buffer.alloc(48);
    packet[0] = 0x23; // leap 0, version 4, mode 3 (client)
    let t1 = 0;
    let finished = false;
    // Once only: an error and a timeout (or a late answer) may both arrive, and a second close() throws.
    const done = (value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      socket.close();
      resolve(value);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    socket.on('error', () => done(null));
    socket.on('message', (msg) => {
      const t4 = Date.now();
      if (msg.length < 48 || (msg[0] & 0x07) !== 4 || msg[1] === 0) return done(null); // not a server answer, or kiss-o'-death
      const ts = (o) => (msg.readUInt32BE(o) - NTP_EPOCH) * 1000 + (msg.readUInt32BE(o + 4) / 2 ** 32) * 1000;
      const t2 = ts(32);
      const t3 = ts(40);
      done({ offset: (t2 - t1 + (t3 - t4)) / 2, rtt: t4 - t1 - (t3 - t2) });
    });
    t1 = Date.now();
    socket.send(packet, port, host, (err) => err && done(null));
  });
}

export function createNtpClock({ servers = DEFAULT_NTP_SERVERS, intervalMs = 10 * 60_000, tries = 4, port = 123, log = () => {} } = {}) {
  let offset = 0;
  let source = null;
  let syncedAt = 0;
  let rtt = null;
  let timer;

  async function sync() {
    let best = null;
    for (const host of servers) {
      for (let i = 0; i < tries; i++) {
        const r = await sntp(host, { port });
        if (r && (!best || r.rtt < best.rtt)) best = { ...r, host };
      }
    }
    if (!best) {
      log(`NTP: no answer from ${servers.join(', ')}${source ? `; keeping the offset from ${source}` : '; using this computer’s clock'}`);
      return false;
    }
    const first = !source;
    offset = best.offset;
    source = best.host;
    rtt = best.rtt;
    syncedAt = Date.now();
    if (first) log(`NTP: synced with ${source}, this computer is ${Math.abs(Math.round(offset))} ms ${offset > 0 ? 'behind' : 'ahead'} (round trip ${Math.round(rtt)} ms)`);
    return true;
  }

  return {
    start() {
      void sync();
      timer = setInterval(() => void sync(), intervalMs);
      timer.unref?.();
    },
    stop: () => clearInterval(timer),
    sync,
    now: () => Date.now() + offset,
    /** What /time reports. */
    status: () => ({ now: Date.now() + offset, synced: !!source, source: source ?? 'server clock', offsetMs: Math.round(offset), rttMs: rtt === null ? null : Math.round(rtt), syncedAt: syncedAt || null }),
  };
}
