// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * /latency: reads the Time picture's QR code with a phone's camera and shows how
 * late the video signal is, wherever it is shown (vMix multiview, OBS, a monitor).
 *
 * Both ends use the commentary server's clock (Finnish NTP time, server/ntp.mjs),
 * each synced over /time: the commentator page that draws the QR code, and this
 * page that reads it. Delay = the moment the camera captured the frame (in server
 * time) − the time in the QR code. The video's own delay (encoders, relays,
 * decoders) is all in it; the clocks only add their sync error (half a round
 * trip to the server, shown).
 *
 * The phone's own part (camera, screen) is measured once with "Calibrate", by
 * reading the "Show time" picture on a screen right next to the phone, and taken
 * off later readings.
 *
 * The QR format is the video-latency app's ({"type":"video-latency-test",
 * "timestamp", "synced", "seq"}), so the app and this page read the same codes.
 */
import jsQR from 'jsqr';
import { makeTimePicture, serverClock, timeText, type ServerClock } from './time-picture';
import { h, store } from './util';

export interface Reading {
  /** ms from the QR's time to the camera's capture of it. */
  latency: number;
  seq: number | null;
  /** The sender's clock was NTP time. */
  synced: boolean;
}

/** A QR code's text → a reading, or null if it is not a Time / video-latency code. */
export function readQr(text: string, capturedAt: number): Reading | null {
  let j: { type?: string; timestamp?: number; synced?: boolean; seq?: number };
  try {
    j = JSON.parse(text);
  } catch {
    return null;
  }
  if (j?.type !== 'video-latency-test' || typeof j.timestamp !== 'number') return null;
  // As the app: a timestamp in seconds is converted to ms.
  const ts = j.timestamp < 1e11 ? j.timestamp * 1000 : j.timestamp;
  return { latency: capturedAt - ts, seq: typeof j.seq === 'number' ? j.seq : null, synced: j.synced === true };
}

/**
 * The last readings: the first sighting of each frame only (a camera faster than
 * the picture sees a frame more than once, later each time).
 */
export class Readings {
  private readonly values: number[] = [];
  private readonly seen = new Set<number>();
  unsynced = 0;
  constructor(private readonly keep = 100) {}

  add(r: Reading): boolean {
    if (r.seq !== null) {
      if (this.seen.has(r.seq)) return false;
      this.seen.add(r.seq);
      if (this.seen.size > 1000) this.seen.delete(this.seen.values().next().value!);
    }
    this.values.push(r.latency);
    if (this.values.length > this.keep) this.values.shift();
    if (!r.synced) this.unsynced++;
    return true;
  }

  clear(): void {
    this.values.length = 0;
    this.seen.clear();
    this.unsynced = 0;
  }

  get count(): number {
    return this.values.length;
  }

  stats(): { median: number; min: number; max: number } | null {
    if (!this.values.length) return null;
    const v = [...this.values].sort((a, b) => a - b);
    return { median: v[Math.floor(v.length / 2)], min: v[0], max: v[v.length - 1] };
  }
}

const ms = (x: number) => `${Math.round(x)} ms`;

export function mountLatency(root: HTMLElement): void {
  const clock = serverClock();
  const clockLine = h('p', { class: 'muted' }, 'Syncing the clock…');
  const tickClock = () => {
    clockLine.textContent = `${timeText(clock.now())} · ${clock.source}${clock.rtt !== null ? ` · good to about ±${Math.ceil(clock.rtt / 2)} ms` : ''}`;
    clockLine.className = clock.synced ? 'muted' : 'error';
  };
  window.setInterval(tickClock, 100);

  const tabs = { measure: h('button', { type: 'button', class: 'primary' }, 'Measure'), show: h('button', { type: 'button' }, 'Show time') };
  const measureView = measurePanel(clock);
  const showView = showPanel(clock);
  showView.el.hidden = true;
  const pick = (which: 'measure' | 'show') => {
    measureView.el.hidden = which !== 'measure';
    showView.el.hidden = which !== 'show';
    tabs.measure.className = which === 'measure' ? 'primary' : '';
    tabs.show.className = which === 'show' ? 'primary' : '';
    if (which === 'show') measureView.stop();
  };
  tabs.measure.addEventListener('click', () => pick('measure'));
  tabs.show.addEventListener('click', () => pick('show'));

  root.replaceChildren(
    h(
      'div',
      { class: 'latency' },
      h('h1', {}, 'Video delay'),
      clockLine,
      h('div', { class: 'row' }, tabs.measure, tabs.show),
      measureView.el,
      showView.el,
    ),
  );
}

/** The phone's camera reading Time codes. */
function measurePanel(clock: ServerClock): { el: HTMLElement; stop: () => void } {
  const readings = new Readings();
  let calibration = store.get<number | null>('latency.calibration', null);
  let calibrating: Readings | null = null;
  const video = h('video', { playsinline: true, muted: true, autoplay: true }) as HTMLVideoElement;
  video.muted = true; // as a property too: iPhone Safari plays inline only then
  const big = h('div', { class: 'latency-big' }, '—');
  const detail = h('p', { class: 'muted' }, 'Point the camera at the Time picture (the QR code).');
  const calNote = h('p', { class: 'muted' });
  const startBtn = h('button', { type: 'button', class: 'primary' }, 'Start camera');
  const calBtn = h('button', { type: 'button' }, 'Calibrate');
  const resetBtn = h('button', { type: 'button' }, 'Start over');
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  let stream: MediaStream | null = null;
  let busy = false;

  const showCal = () => {
    calNote.textContent = calibrating
      ? `Calibrating: ${calibrating.count} / 40 readings of a screen next to the phone…`
      : calibration === null
        ? 'Not calibrated: the phone’s own camera and screen delay (often 50–150 ms) is included. Calibrate once: open this page’s “Show time” on a screen next to you, point the phone at it, press Calibrate.'
        : `Calibrated: ${ms(calibration)} of the phone’s own camera and screen delay is taken off.`;
  };
  showCal();

  const render = () => {
    const s = readings.stats();
    if (!s) return;
    const off = calibration ?? 0;
    big.textContent = ms(s.median - off);
    detail.textContent = `median of ${readings.count} frames · min ${ms(s.min - off)} · max ${ms(s.max - off)}${calibration === null ? ' · not calibrated' : ''}${readings.unsynced ? ` · ${readings.unsynced} from a sender without NTP time` : ''}`;
  };

  // The moment the camera captured the frame, in the server's time.
  const capturedAt = (now: number, meta?: { captureTime?: number }) => performance.timeOrigin + (meta?.captureTime ?? now) + clock.offset;

  const onFrame = (now: number, meta?: { captureTime?: number }) => {
    if (!stream) return;
    next();
    if (busy || !video.videoWidth) return;
    busy = true;
    const at = capturedAt(now, meta);
    // Decode at up to 960 px wide: enough for a code that fills a fair part of the view.
    const scale = Math.min(1, 960 / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    g.drawImage(video, 0, 0, canvas.width, canvas.height);
    const img = g.getImageData(0, 0, canvas.width, canvas.height);
    const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
    const r = code ? readQr(code.data, at) : null;
    if (r) {
      if (calibrating) {
        calibrating.add(r);
        if (calibrating.count >= 40) {
          calibration = calibrating.stats()!.median;
          store.set('latency.calibration', calibration);
          calibrating = null;
          readings.clear();
        }
        showCal();
      } else if (readings.add(r)) render();
    }
    busy = false;
  };
  const next = () => {
    const v = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, meta: { captureTime?: number }) => void) => number };
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(onFrame);
    else window.setTimeout(() => onFrame(performance.now()), 33);
  };

  const stop = () => {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    startBtn.textContent = 'Start camera';
  };
  startBtn.addEventListener('click', async () => {
    if (stream) return stop();
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } }, audio: false });
    } catch (err) {
      detail.textContent = `No camera: ${(err as Error).message}`;
      return;
    }
    video.srcObject = stream;
    await video.play().catch(() => undefined);
    startBtn.textContent = 'Stop camera';
    next();
  });
  calBtn.addEventListener('click', () => {
    calibrating = new Readings(40);
    showCal();
  });
  resetBtn.addEventListener('click', () => {
    readings.clear();
    big.textContent = '—';
    detail.textContent = 'Point the camera at the Time picture (the QR code).';
  });

  const el = h('section', { class: 'card latency-measure' }, big, detail, video, h('div', { class: 'row' }, startBtn, calBtn, resetBtn), calNote);
  return { el, stop };
}

/** The Time picture on this screen: a target for calibrating, or a reference anywhere. */
function showPanel(clock: ServerClock): { el: HTMLElement } {
  const picture = makeTimePicture(clock);
  picture.canvas.className = 'latency-show';
  const el = h(
    'section',
    { class: 'card' },
    picture.canvas,
    h('p', { class: 'muted' }, 'To calibrate: open “Measure” on the phone, point it at this screen from close by, and press Calibrate there.'),
  );
  return { el };
}
