#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * A stand-in for the WebRTC gateway (docs/WEBRTC-GATEWAY.md) on this computer,
 * for trying the "WebRTC gateway" production kind before the real gateway
 * exists, and for the browser test. MediaMTX does the WebRTC, ffmpeg makes the
 * test streams, and a small HTTP front speaks the contract's signalling:
 * bearer token, CORS, Location on our own origin, 503 while there is no signal.
 *
 *   POST /whep/program          720p25 test picture with this computer's clock, 440 Hz beeps
 *                               (H.264 without B-frames, keyframe every second, Opus)
 *   POST /whep/pgm              640×360 test pattern, no sound
 *   POST /whip/commentary/<n>   commentary of position n; a new publish replaces the old one
 *   PATCH/DELETE /session/…     the sessions made above
 *   GET  /health
 *
 *   node test/fake-gateway.mjs [--port 8970] [--token <bearer token>] [--measure]
 *
 * --measure times the page's test tone (a beep on every 10th second) arriving in
 * commentary 1. Plain http works only with pages on this computer (localhost);
 * the server accepts http:// gateway addresses only for localhost / 127.0.0.1.
 * Needs ffmpeg (libx264, libopus) and local-commentary/bin/mediamtx
 * (node local-commentary/fetch-tools.mjs).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MEDIAMTX = path.join(ROOT, 'local-commentary', 'bin', process.platform === 'win32' ? 'mediamtx.exe' : 'mediamtx');
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

// The clock burned into the picture: local time with milliseconds, as on the commentator page.
const midnight = new Date();
midnight.setHours(0, 0, 0, 0);
const font = process.platform === 'win32' ? "fontfile='C\\:/Windows/Fonts/arial.ttf':" : '';
const CLOCK = [
  `setpts=(RTCTIME/1000000-${midnight.getTime() / 1000})/TB`,
  `drawtext=${font}text='%{pts\\:hms}':fontsize=80:fontcolor=white:box=1:boxcolor=black@0.8:boxborderw=14:x=(w-tw)/2:y=h*0.62`,
  `drawtext=${font}text='WebRTC gateway stand-in':fontsize=36:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=10:x=(w-tw)/2:y=h*0.62-70`,
  'setpts=N/FRAME_RATE/TB',
].join(',');
const H264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-profile:v', 'baseline', '-pix_fmt', 'yuv420p', '-g', '25', '-bsf:v', 'dump_extra=freq=keyframe'];

/**
 * @param {object} [o]
 * @param {number} [o.port]     HTTP port of the gateway (default: a free one)
 * @param {string} [o.token]    bearer token every call must carry ('' = none)
 * @param {boolean} [o.measure] time the test tone's beeps in commentary 1
 * @param {number[]} [o.levels]  positions whose commentary sound is watched: events.heard[n] = when it last had sound
 * @param {(line: string) => void} [o.log]
 */
export async function startFakeGateway({ port, token = '', measure = false, levels = [], log = () => {} } = {}) {
  if (!fs.existsSync(MEDIAMTX)) throw new Error(`${MEDIAMTX} is missing: run node local-commentary/fetch-tools.mjs`);
  const [httpPort, webrtcPort, rtspPort, iceUdp, iceTcp] = await Promise.all([port ?? freePort(), freePort(), freePort(), freePort(), freePort()]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-gateway-'));
  const rtsp = (p) => `rtsp://127.0.0.1:${rtspPort}/${p}`;
  const children = new Set();
  let stopping = false;
  /** What reached the gateway, for tests. */
  const events = { posts: { program: 0, pgm: 0, commentary: 0 }, deletes: 0, refused: 0, beeps: [], heard: {} };

  /** Runs a process, and again a second after it ends, until stop(). */
  function keep(name, cmd, argv, onStdout) {
    let child;
    const run = () => {
      if (stopping) return;
      child = spawn(cmd, argv, { windowsHide: true });
      children.add(child);
      let tail = '';
      child.stderr.on('data', (d) => (tail = (tail + d).slice(-1500)));
      if (onStdout) child.stdout.on('data', onStdout);
      else child.stdout.on('data', (d) => log(`[${name}] ${String(d).trim()}`));
      child.on('exit', (code) => {
        children.delete(child);
        if (!stopping && !name.startsWith('commentary')) log(`[${name}] stopped (${code}): ${tail.trim().split('\n').at(-1) ?? ''}`);
        setTimeout(run, 1000);
      });
    };
    run();
    return { kill: () => child?.kill() };
  }

  fs.writeFileSync(
    path.join(dir, 'mediamtx.yml'),
    `logLevel: warn
logDestinations: [stdout]
api: false
metrics: false
pprof: false
playback: false
rtmp: false
hls: false
srt: false
moq: false
authMethod: internal
authInternalUsers:
  - user: any
    ips: ['127.0.0.1/32', '::1/128']
    permissions:
      - action: publish
      - action: read
rtsp: true
rtspTransports: [tcp]
rtspAddress: 127.0.0.1:${rtspPort}
webrtc: true
webrtcAddress: 127.0.0.1:${webrtcPort}
webrtcLocalUDPAddress: 127.0.0.1:${iceUdp}
webrtcLocalTCPAddress: 127.0.0.1:${iceTcp}
webrtcIPsFromInterfaces: false
webrtcAdditionalHosts: [127.0.0.1]
webrtcICEServers2: []
paths:
  all_others:
`,
  );
  const mediamtx = keep('MediaMTX', MEDIAMTX, [path.join(dir, 'mediamtx.yml')]);

  keep('program', FFMPEG, [
    '-nostdin', '-hide_banner', '-loglevel', 'error',
    '-re', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=25',
    '-re', '-f', 'lavfi', '-i', 'sine=frequency=440:beep_factor=4:sample_rate=48000',
    '-vf', CLOCK, ...H264, '-b:v', '3M',
    '-c:a', 'libopus', '-b:a', '128k', '-ar', '48000', '-ac', '2', '-application', 'lowdelay',
    '-f', 'rtsp', '-rtsp_transport', 'tcp', rtsp('program'),
  ]);
  keep('pgm', FFMPEG, [
    '-nostdin', '-hide_banner', '-loglevel', 'error',
    '-re', '-f', 'lavfi', '-i', 'smptehdbars=size=640x360:rate=25',
    ...H264, '-b:v', '1M', '-an',
    '-f', 'rtsp', '-rtsp_transport', 'tcp', rtsp('pgm'),
  ]);
  if (measure) {
    // The commentary's sound, 8 kHz mono: each beep's arrival after its 10-s mark is the delay.
    let quietFor = 0;
    let rest = Buffer.alloc(0);
    keep('commentary', FFMPEG, [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-fflags', 'nobuffer', '-flags', 'low_delay',
      '-probesize', '32768', '-analyzeduration', '200000', '-rtsp_transport', 'tcp',
      '-i', rtsp('commentary1'), '-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 's16le', '-flush_packets', '1', 'pipe:1',
    ], (chunk) => {
      const now = Date.now();
      const buf = Buffer.concat([rest, chunk]);
      const n = Math.floor(buf.length / 2);
      rest = buf.subarray(n * 2);
      for (let i = 0; i < n; i += 80) {
        let peak = 0;
        for (let j = i; j < Math.min(n, i + 80); j++) peak = Math.max(peak, Math.abs(buf.readInt16LE(j * 2)));
        if (peak > 3000 && quietFor > 2 * 8000) {
          const arrived = now - ((n - i) / 8000) * 1000;
          // Arrival is estimated back from the chunk, so a near-instant beep can land just before its mark.
          const since = (arrived - Math.floor(arrived / 10_000) * 10_000) / 1000;
          const delay = since > 9 ? since - 10 : since;
          events.beeps.push(delay);
          log(`[commentary] beep delay ${delay.toFixed(2)} s`);
        }
        quietFor = peak > 3000 ? 0 : quietFor + 80;
      }
    });
  }

  // Is there sound in a position's commentary? (8 kHz mono; silence while the commentator is off air.)
  for (const n of levels) {
    events.heard[n] = 0;
    keep(`commentary${n}`, FFMPEG, [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-fflags', 'nobuffer', '-flags', 'low_delay',
      '-probesize', '32768', '-analyzeduration', '200000', '-rtsp_transport', 'tcp',
      '-i', rtsp(`commentary${n}`), '-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 's16le', '-flush_packets', '1', 'pipe:1',
    ], (chunk) => {
      for (let i = 0; i + 1 < chunk.length; i += 2) {
        if (Math.abs(chunk.readInt16LE(i)) > 1000) {
          events.heard[n] = Date.now();
          break;
        }
      }
    });
  }

  const read = async (req) => {
    const parts = [];
    for await (const c of req) parts.push(c);
    return Buffer.concat(parts);
  };

  const server = http.createServer(async (req, res) => {
    const cors = {
      'access-control-allow-origin': req.headers.origin ?? '*',
      'access-control-allow-methods': 'POST, PATCH, DELETE, OPTIONS',
      'access-control-allow-headers': 'Authorization, Content-Type, If-Match',
      'access-control-expose-headers': 'Location, Link, ETag',
      vary: 'Origin',
    };
    const send = (status, body = '', headers = {}) => res.writeHead(status, { ...cors, ...headers }).end(body);
    const { pathname } = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'OPTIONS') return send(204);
    if (pathname === '/health' && req.method === 'GET') return send(200, '{"ok":true}', { 'content-type': 'application/json' });
    if (token && req.headers.authorization !== `Bearer ${token}`) {
      events.refused++;
      return send(401, 'wrong or missing token');
    }
    let upstream;
    let kind;
    let m;
    if (req.method === 'POST' && (m = pathname.match(/^\/whep\/(program|pgm)$/))) [upstream, kind] = [`/${m[1]}/whep`, m[1]];
    else if (req.method === 'POST' && (m = pathname.match(/^\/whip\/commentary\/(\d{1,2})$/))) [upstream, kind] = [`/commentary${m[1]}/whip`, 'commentary'];
    else if ((req.method === 'PATCH' || req.method === 'DELETE') && (m = pathname.match(/^\/session(\/[\w-]+\/(?:whip|whep)\/[\w-]+)$/))) upstream = m[1];
    else {
      log(`${req.method} ${pathname} → 404 (unknown address)`);
      return send(404, 'unknown address');
    }
    try {
      const body = await read(req);
      const r = await fetch(`http://127.0.0.1:${webrtcPort}${upstream}`, {
        method: req.method,
        headers: { ...(req.headers['content-type'] ? { 'content-type': req.headers['content-type'] } : {}), ...(req.headers['if-match'] ? { 'if-match': req.headers['if-match'] } : {}) },
        body: body.length ? body : undefined,
      });
      // No stream on the path yet: the contract's "no signal" answer.
      if (req.method === 'POST' && kind !== 'commentary' && r.status === 404) return send(503, 'no signal yet');
      if (kind && r.ok) events.posts[kind]++;
      // Counted as received: the page closes its side first, so the session may already be gone (404).
      if (req.method === 'DELETE') events.deletes++;
      if (req.method !== 'POST') log(`${req.method} ${pathname} → ${r.status}`);
      const location = r.headers.get('location');
      const headers = { 'content-type': r.headers.get('content-type') ?? 'text/plain' };
      if (location) headers.location = `/session${new URL(location, `http://127.0.0.1:${webrtcPort}${upstream}`).pathname}`;
      if (r.headers.get('etag')) headers.etag = r.headers.get('etag');
      send(r.status, Buffer.from(await r.arrayBuffer()), headers);
    } catch (err) {
      send(503, `media server not reachable: ${err.message}`);
    }
  });
  await new Promise((resolve) => server.listen(httpPort, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${httpPort}`;
  log(`WebRTC gateway stand-in on ${url}${token ? ' (bearer token required)' : ''}`);

  return {
    url,
    events,
    /** Kills the media server, as a gateway restart would: every session breaks, and it comes back by itself. */
    restartMedia: () => mediamtx.kill(),
    async stop() {
      stopping = true;
      server.close();
      for (const c of children) c.kill();
      await new Promise((r) => setTimeout(r, 1000));
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    },
  };
}

// Run on its own: node test/fake-gateway.mjs
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
  const gw = await startFakeGateway({ port: Number(opt('port', 8970)), token: opt('token', ''), measure: args.includes('--measure'), log: console.log });
  console.log(`Fill in the production (transport: WebRTC gateway):
  Incoming stream   ${gw.url}/whep/program
  PGM               ${gw.url}/whep/pgm
  Commentary out n  ${gw.url}/whip/commentary/<n>
  Bearer token      ${opt('token', '(none)')}
Ctrl+C to stop.`);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => void gw.stop().then(() => process.exit(0)));
}
