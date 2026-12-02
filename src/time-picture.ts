// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * The "Time" picture: sent instead of the camera to measure the picture's delay
 * with the video-latency Android app (video-latency/).
 *
 * Each frame shows a QR code with the app's JSON, {"type":"video-latency-test",
 * "timestamp":<ms since 1970>, "synced", "seq", "mode":"ntp-matched"}, and the same
 * time as HH:MM:SS:ms (Finnish time). The time is the commentary server's
 * NTP-corrected clock (Finnish time servers, server/ntp.mjs), synced over /time
 * like NTP: the best of several round trips, halved.
 *
 * Each frame is drawn and then handed to the stream (captureStream(0) +
 * requestFrame), so its timestamp is when it left the page, not up to a frame
 * earlier.
 */
import qrcode from 'qrcode-generator';

export interface ServerClock {
  now(): number;
  /** ms to add to this computer's clock (Date.now()) for the server's time. */
  offset: number;
  /** Round trip of the best sync (ms); the sync is good to about half of it. null before the first sync. */
  rtt: number | null;
  /** NTP-synced on the server, and from which server. */
  synced: boolean;
  source: string;
  stop(): void;
}

/** The commentary server's clock (Finnish time when the server reaches NTP), synced now and every minute. */
export function serverClock(): ServerClock {
  const clock: ServerClock = {
    now: () => Date.now() + clock.offset,
    offset: 0,
    rtt: null,
    synced: false,
    source: 'this computer (not synced yet)',
    stop: () => window.clearInterval(timer),
  };
  const sync = async () => {
    let best: { rtt: number; offset: number; synced: boolean; source: string } | null = null;
    for (let i = 0; i < 8; i++) {
      try {
        const t0 = Date.now();
        const r = (await (await fetch('/time', { cache: 'no-store' })).json()) as { now: number; synced?: boolean; source?: string };
        const t1 = Date.now();
        if (!best || t1 - t0 < best.rtt) best = { rtt: t1 - t0, offset: r.now - (t0 + t1) / 2, synced: !!r.synced, source: r.source ?? 'server clock' };
      } catch {
        /* try the next round */
      }
    }
    if (!best) return;
    clock.offset = best.offset;
    clock.rtt = best.rtt;
    clock.synced = best.synced;
    clock.source = best.synced ? `Finnish time, ${best.source}` : 'the commentary server’s clock (no NTP)';
  };
  void sync();
  const timer = window.setInterval(() => void sync(), 60_000);
  return clock;
}

const HELSINKI = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Helsinki', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

/** HH:MM:SS:ms in Finnish time. */
export function timeText(ms: number): string {
  return `${HELSINKI.format(new Date(ms))}:${String(Math.floor(ms) % 1000).padStart(3, '0')}`;
}

/** The QR code's text, as the app reads it. */
export function qrPayload(timestamp: number, synced: boolean, seq: number): string {
  return JSON.stringify({ type: 'video-latency-test', timestamp: Math.round(timestamp), synced, seq, mode: 'ntp-matched' });
}

export function makeTimePicture(clock: ServerClock): { track: MediaStreamTrack; canvas: HTMLCanvasElement; stop: () => void } {
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const g = canvas.getContext('2d')!;
  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as MediaStreamTrack & { requestFrame?: () => void };
  let seq = 0;
  const draw = () => {
    const now = clock.now();
    seq++;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    // The QR code: black on white, with a quiet zone, as large as fits on the left.
    const qr = qrcode(0, 'M');
    qr.addData(qrPayload(now, clock.synced, seq));
    qr.make();
    const n = qr.getModuleCount();
    const cell = Math.floor(640 / (n + 8));
    const size = cell * (n + 8);
    const x0 = 40 + cell * 4;
    const y0 = (canvas.height - size) / 2 + cell * 4;
    g.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) g.fillRect(x0 + c * cell, y0 + r * cell, cell, cell);
    // The same time, readable.
    const left = 40 + size + 20;
    const width = canvas.width - left - 40;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = 'bold 100px monospace';
    const text = timeText(now);
    const fit = Math.min(100, (100 * width) / g.measureText(text).width);
    g.font = `bold ${Math.floor(fit)}px monospace`;
    g.fillText(text, left + width / 2, canvas.height / 2);
    // Where the time comes from, shrunk to its half of the picture: it must never reach the QR code's quiet zone.
    const note = clock.synced ? clock.source : `${clock.source}: not Finnish NTP time`;
    g.font = '26px sans-serif';
    g.font = `${Math.floor(Math.min(26, (26 * width) / g.measureText(note).width))}px sans-serif`;
    g.fillStyle = clock.synced ? '#444' : '#b00';
    g.fillText(note, left + width / 2, canvas.height / 2 + 90);
    track.requestFrame?.();
  };
  draw();
  const timer = window.setInterval(draw, 40); // 25 frames a second
  return {
    track,
    canvas,
    stop: () => {
      window.clearInterval(timer);
      track.stop();
    },
  };
}
