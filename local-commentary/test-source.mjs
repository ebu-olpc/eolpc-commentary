#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Stand-in for vMix when testing Local commentary without a real production:
 *
 *   program     SRT listener on 127.0.0.1:9000: 1080p50 colour bars with this
 *               computer's clock (HH:MM:SS.mmm) burned in, and a tone that
 *               beeps every second. H.264, or HEVC with --hevc.
 *   commentary  SRT listener on 127.0.0.1:9001: prints what arrives once a
 *               second (or plays it with --play).
 *
 * Set the production's incoming SRT to caller 127.0.0.1:9000 and the outgoing
 * one to caller 127.0.0.1:9001. Delay = the clock on the commentator page
 * ("Show clock" in Connection details) minus the clock in the picture.
 *
 *   node test-source.mjs [--hevc] [--1080p25] [--passphrase <10+ chars>] [--streamid <id>]
 *                        [--host 0.0.0.0] [--program-port 9000] [--commentary-port 9001] [--play]
 *                        [--commentary-after <s>]   start listening for the commentary late
 *                        [--measure]                time beeps sent on every 10th second (the page's test tone)
 *                        [--measure-video]          also time the test picture's white flashes
 *                        [--no-program]             only receive the commentary
 *                        [--clock <url>]            use the clock of the commentary server at <url> (the
 *                                                   commentator's computer) when this one is not in sync
 */
import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import { progressParser, srtUrl } from './ffmpeg-args.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const has = (name) => args.includes(`--${name}`);
const host = opt('host', '127.0.0.1');
const passphrase = opt('passphrase', '');
const streamId = opt('streamid', '');
const rate = has('1080p25') ? 25 : 50;
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';

// Local midnight as a Unix time: pts = seconds since then, shown as HH:MM:SS.mmm.
const midnight = new Date();
midnight.setHours(0, 0, 0, 0);
const font = process.platform === 'win32' ? "fontfile='C\\:/Windows/Fonts/arial.ttf':" : '';
const clock = [
  `setpts=(RTCTIME/1000000-${midnight.getTime() / 1000})/TB`,
  `drawtext=${font}text='%{pts\\:hms}':fontsize=110:fontcolor=white:box=1:boxcolor=black@0.8:boxborderw=20:x=(w-tw)/2:y=h*0.62`,
  `drawtext=${font}text='Local commentary test source':fontsize=48:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=12:x=(w-tw)/2:y=h*0.62-90`,
  'setpts=N/FRAME_RATE/TB',
].join(',');

const program = {
  mode: 'listener', host, port: Number(opt('program-port', 9000)), latency: 200, passphrase, streamId,
};
const commentary = {
  mode: 'listener', host, port: Number(opt('commentary-port', 9001)), latency: 200, passphrase, streamId,
};

function run(name, argv, onStdout, onFd3) {
  const child = spawn(ffmpeg, argv, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', ...(onFd3 ? ['pipe'] : [])] });
  let tail = '';
  child.stderr.on('data', (d) => {
    tail = (tail + d).slice(-2000);
  });
  if (onStdout) child.stdout.on('data', onStdout);
  if (onFd3) child.stdio[3].on('data', onFd3);
  child.on('exit', (code) => {
    console.log(`[${name}] ffmpeg stopped (${code}). Last output:\n${tail.trim().split('\n').slice(-5).join('\n')}`);
    if (!stopping) setTimeout(() => run(name, argv, onStdout, onFd3), 1000);
  });
  children.push(child);
  return child;
}

/**
 * --measure: the commentary carries a beep on every 10th second of the
 * sender's clock (the browser test makes the page's microphone do that).
 * Each beep's arrival time here, minus that 10-s mark, is the delay.
 */
/**
 * --clock <url>: the sender's clock is elsewhere (and this one may be off, with
 * NTP blocked). Asks <url>/time a few times and keeps the offset from the
 * quickest answer, as NTP does: millisecond-accurate on a LAN.
 */
let clockOffset = 0;
async function syncClock(base) {
  let best = null;
  for (let i = 0; i < 10; i++) {
    const t0 = Date.now();
    const { now } = await (await fetch(`${base.replace(/\/+$/, '')}/time`)).json();
    const t1 = Date.now();
    if (!best || t1 - t0 < best.rtt) best = { rtt: t1 - t0, offset: now - (t0 + t1) / 2 };
  }
  clockOffset = best.offset;
  console.log(`Clock: ${base} is ${(clockOffset / 1000).toFixed(3)} s ahead of this computer (round trip ${best.rtt} ms)`);
}
if (opt('clock')) {
  await syncClock(opt('clock'));
  // Clocks drift; check again now and then.
  setInterval(() => syncClock(opt('clock')).catch(() => {}), 60_000);
}

/**
 * --measure-video: the commentary's picture flashes white on every 10th second
 * of the sender's clock (the page's test picture). Frames arrive here as tiny
 * grey images; a player is modelled as for the sound (25 fps from the first frame).
 */
function flashMeter() {
  const SIZE = 32 * 18;
  let frames = 0;
  let firstAt = 0;
  let lastAt = 0;
  let darkFor = 0;
  let rest = Buffer.alloc(0);
  return (chunk) => {
    const now = Date.now() + clockOffset;
    let buf = Buffer.concat([rest, chunk]);
    if (now - lastAt > 1000) {
      firstAt = 0;
      frames = 0;
    }
    lastAt = now;
    while (buf.length >= SIZE) {
      let sum = 0;
      for (let i = 0; i < SIZE; i++) sum += buf[i];
      buf = buf.subarray(SIZE);
      if (!firstAt) {
        firstAt = now;
        console.log('[commentary] picture: frames arriving (waiting for a white flash; turn the test tone on with the camera)');
      }
      const bright = sum / SIZE > 180;
      if (bright && darkFor > 50) {
        // Arrival only: a player shows frames by their timestamps (set on arrival in Local
        // commentary), so counting frames at 25 fps would misjudge a copied stream's start.
        const at = (t) => ((t - Math.floor(t / 10_000) * 10_000) / 1000).toFixed(2);
        console.log(`[commentary] picture delay ${at(now)} s (frame decoded here, one frame at a time)`);
      }
      darkFor = bright ? 0 : darkFor + 1;
      frames++;
    }
    rest = buf;
  };
}

function beepMeter() {
  const RATE = 8000;
  let samples = 0;
  let firstAt = 0;
  let lastAt = 0;
  let quietFor = 0;
  let rest = Buffer.alloc(0);
  return (chunk) => {
    // On the sender's clock (--clock), so the 10-s marks line up.
    const now = Date.now() + clockOffset;
    const buf = Buffer.concat([rest, chunk]);
    const usable = buf.length - (buf.length % 2);
    rest = buf.subarray(usable);
    const n = usable / 2;
    // After a gap (a reconnect), a player starts again from what arrives next.
    if (now - lastAt > 1000) {
      firstAt = 0;
      samples = 0;
    }
    lastAt = now;
    if (!firstAt && n) firstAt = now - (n / RATE) * 1000;
    for (let i = 0; i < n; i += 80) {
      // 10 ms windows
      let peak = 0;
      for (let j = i; j < Math.min(n, i + 80); j++) peak = Math.max(peak, Math.abs(buf.readInt16LE(j * 2)));
      if (peak > 3000 && quietFor > 2 * RATE) {
        // Played: when a player that starts with the first sound and plays at a steady
        // rate reaches this window (what a listener hears). Arrived: when the data came.
        const played = firstAt + ((samples + i) / RATE) * 1000;
        const arrived = now - ((n - i) / RATE) * 1000;
        const at = (t) => ((t - Math.floor(t / 10_000) * 10_000) / 1000).toFixed(2);
        console.log(`[commentary] beep delay ${at(played)} s (data arrived ${at(arrived)} s)`);
      }
      quietFor = peak > 3000 ? 0 : quietFor + 80;
    }
    samples += n;
  };
}
const children = [];
let stopping = false;

const video = has('hevc')
  ? ['-c:v', 'libx265', '-preset', 'ultrafast', '-tune', 'zerolatency', '-x265-params', 'log-level=error:keyint=50', '-b:v', '8M']
  // Like a broadcast encoder: B-frames on, so the helper has to re-encode.
  : ['-c:v', 'libx264', '-preset', 'veryfast', '-bf', '2', '-g', '50', '-b:v', '8M'];

// --no-program: only receive the commentary (e.g. measuring on the receiving computer).
if (!has('no-program')) run('program', [
  '-nostdin', '-hide_banner', '-loglevel', 'warning',
  '-re', '-f', 'lavfi', '-i', `testsrc2=size=1920x1080:rate=${rate}`,
  '-re', '-f', 'lavfi', '-i', 'sine=frequency=440:beep_factor=4:sample_rate=48000',
  '-vf', clock, ...video, '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '192k', '-ac', '2',
  '-f', 'mpegts', srtUrl(program),
]);

let lastReport = 0;
if (has('play')) {
  const ffplay = process.env.FFPLAY_PATH || 'ffplay';
  const child = spawn(ffplay, ['-hide_banner', '-loglevel', 'warning', '-fflags', 'nobuffer', '-window_title', 'Commentary from Local commentary', srtUrl(commentary)], { stdio: 'inherit' });
  children.push(child);
} else {
  // --commentary-after <s>: start listening late, like a receiver that is not ready yet.
  // Meanwhile the port swallows packets without answering, as a firewall does
  // (a closed port would refuse at once, which hides the problem).
  const after = Number(opt('commentary-after', 0)) * 1000;
  const sink = after ? dgram.createSocket('udp4').on('error', () => {}).bind(commentary.port, host) : null;
  setTimeout(() => {
    sink?.close();
    if (has('measure')) {
      run('commentary', [
        '-nostdin', '-hide_banner', '-loglevel', 'warning', '-fflags', 'nobuffer', '-flags', 'low_delay',
        // The picture needs a larger probe to be found (its first keyframe); -fflags nobuffer drops what is probed.
        ...(process.env.MEASURE_PROBE
          ? process.env.MEASURE_PROBE.split(' ')
          : has('measure-video') ? ['-probesize', '2000000', '-analyzeduration', '1500000'] : ['-probesize', '32768', '-analyzeduration', '200000']),
        '-i', srtUrl(commentary), '-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 's16le', '-flush_packets', '1', 'pipe:1',
        ...(has('measure-video') ? ['-map', '0:v:0', '-vf', 'scale=32:18,format=gray', '-f', 'rawvideo', '-flush_packets', '1', 'pipe:3'] : []),
      ], beepMeter(), has('measure-video') ? flashMeter() : undefined);
    } else {
      run('commentary', [
        '-nostdin', '-hide_banner', '-loglevel', 'warning', '-nostats', '-progress', 'pipe:1', '-stats_period', '1',
        '-i', srtUrl(commentary), '-map', '0', '-c', 'copy', '-f', 'null', '-',
      ], progressParser((b) => {
        if (Date.now() - lastReport < 1000) return;
        lastReport = Date.now();
        console.log(`[commentary] receiving: ${b.out_time ?? '?'} · ${b.total_size ?? '?'} bytes · ${b.bitrate ?? ''}`);
      }));
    }
  }, after);
}

if (!has('no-program')) console.log(`Program:    ${has('hevc') ? 'HEVC' : 'H.264'} 1080p${rate} on ${srtUrl(program)} (listener; set the production's incoming SRT to caller ${host}:${program.port})`);
console.log(`Commentary: listening on ${srtUrl(commentary)} (set the outgoing SRT to caller ${host}:${commentary.port})`);
console.log('Ctrl+C to stop.');
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    stopping = true;
    children.forEach((c) => c.kill());
    process.exit(0);
  });
}
