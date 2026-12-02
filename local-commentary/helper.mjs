#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Local commentary: the program on the commentator's own computer that turns
 * SRT into WebRTC and back, so the commentator page works the same with a
 * local SRT production (vMix, an OB van, an encoder) as with EOLPC.
 *
 *   production ──SRT──► ffmpeg ──RTSP──► MediaMTX ──WHEP──► commentator page   (incoming stream, "program")
 *   production ──SRT──► ffmpeg ──RTSP──► MediaMTX ──WHEP──► commentator page   (PGM, optional: picture-in-picture)
 *   production ◄──SRT── ffmpeg ◄──RTSP── MediaMTX ◄──WHIP── commentator page   (commentary)
 *
 * Everything listens on 127.0.0.1 only, so it needs no administrator rights
 * and no firewall rule (SRT in caller mode only makes outgoing connections).
 * The page talks to this helper at http://127.0.0.1:8930:
 *
 *   GET    /health          running? tools found? is this site allowed?
 *   POST   /session         start: { input, pgm, output, output2, preview, video, camera, camera2 } (SRT settings from the production;
 *                           output2: a second commentator at this computer, with a commentary of their own)
 *   GET    /session         state and statistics
 *   DELETE /session         stop
 *   POST   /session/software-encoder   the browser cannot decode the hardware encoder's video
 *   POST   /whep            incoming stream for the page (SDP offer → answer)
 *   POST   /whep/pgm        the PGM for the picture-in-picture (when the production has one)
 *   POST   /whip            commentary from the page (SDP offer → answer)
 *   POST   /whip/2          the second commentator's commentary (when the session has output2)
 *   PATCH/DELETE /webrtc/…  the WebRTC sessions created above
 *
 * Which sites may use it: http://localhost and http://127.0.0.1 always, plus
 * the sites allowed by starting it from a commentator page
 * (opencommentary://start?origin=…, registered by install-windows.cmd) or
 * listed in LOCAL_COMMENTARY_ORIGINS. Allowed sites are remembered.
 *
 * Usage: node helper.mjs [--launch <opencommentary://… url>]
 * Env:   LOCAL_COMMENTARY_PORT (8930; MediaMTX uses the next four ports; the LAN WebRTC page +20 and +21)
 *        LOCAL_COMMENTARY_DATA (settings folder), LOCAL_COMMENTARY_ORIGINS (comma separated)
 *        FFMPEG_PATH, MEDIAMTX_PATH (otherwise bin/ next to this file, then PATH)
 *        LOCAL_COMMENTARY_DEBUG=1 for MediaMTX's debug log
 *        LOCAL_COMMENTARY_STAY=1 to keep running after the last session (it closes by itself otherwise)
 *        LOCAL_COMMENTARY_ENCODER=libx264|h264_videotoolbox|h264_nvenc|h264_qsv|h264_amf to skip the encoder probe
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ENCODER_ORDER,
  cameraArgs,
  commentaryArgs,
  encoderProbeArgs,
  parseStreamInfo,
  programArgs,
  progressParser,
  redactedSrtUrl,
} from './ffmpeg-args.mjs';
import { startLanWebrtc } from './lan-webrtc.mjs';
import { VERSION, compareVersions, dataDir } from './paths.mjs';

export { VERSION };
// Packaged as one program file (package/main.mjs): its tools are in bin/ next to the program.
const HERE = globalThis.__LOCAL_COMMENTARY_PACKAGED__
  ? path.dirname(process.execPath)
  : path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const PORT = Number(env.LOCAL_COMMENTARY_PORT || 8930);
const RTSP_PORT = PORT + 1;
const WEBRTC_PORT = PORT + 2;
const ICE_PORT = PORT + 3;
// Once a page has microphone permission, Chrome sends ICE from the network
// adapters' addresses, which cannot reach 127.0.0.1 over UDP. Over TCP they can.
const ICE_TCP_PORT = PORT + 4;
// The commentary as WebRTC on the local network (lan-webrtc.mjs): page, and media relay on +1.
const LAN_PORT = Number(env.LOCAL_COMMENTARY_LAN_PORT || PORT + 20);
const DATA = dataDir(env);
const log = (msg) => console.log(`${new Date().toTimeString().slice(0, 8)} ${msg}`);

// ---------------------------------------------------------------------------
// Tools

const exe = (name) => (process.platform === 'win32' ? `${name}.exe` : name);

/** FFMPEG_PATH / MEDIAMTX_PATH, then bin/ next to this file, then PATH. */
function findTool(name, envVar) {
  const candidates = [env[envVar], path.join(HERE, 'bin', exe(name))].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8', windowsHide: true });
  const found = which.status === 0 ? which.stdout.split(/\r?\n/).find(Boolean) : null;
  return found?.trim() || null;
}

// Generous: antivirus holds a freshly downloaded program on its first start while
// it checks it (Defender's cloud check took ~18 s for ffmpeg on a company computer).
function toolVersion(file, args) {
  const r = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  return r.status === 0 ? (r.stdout || r.stderr).split(/\r?\n/)[0].trim() : null;
}

const tools = {
  ffmpeg: findTool('ffmpeg', 'FFMPEG_PATH'),
  mediamtx: findTool('mediamtx', 'MEDIAMTX_PATH'),
};
console.log('Checking ffmpeg and MediaMTX (the first start can take a minute while antivirus checks them)…');
const versions = {
  ffmpeg: tools.ffmpeg && toolVersion(tools.ffmpeg, ['-hide_banner', '-version']),
  mediamtx: tools.mediamtx && toolVersion(tools.mediamtx, ['--version']),
};
const problems = [];
const FFMPEG_DID_NOT_START = `ffmpeg (${tools.ffmpeg}) did not start. Antivirus may still be checking it or may have blocked it; trying again…`;
const ffmpegSrtProblem = () =>
  spawnSync(tools.ffmpeg, ['-hide_banner', '-protocols'], { encoding: 'utf8', windowsHide: true, timeout: 60_000 }).stdout?.includes('srt')
    ? null
    : 'This ffmpeg has no SRT support. Use a full build (for example from gyan.dev or BtbN).';
if (!tools.ffmpeg) problems.push(`ffmpeg was not found. Put ${exe('ffmpeg')} in ${path.join(HERE, 'bin')}, or set FFMPEG_PATH.`);
else if (!versions.ffmpeg) problems.push(FFMPEG_DID_NOT_START);
else {
  const p = ffmpegSrtProblem();
  if (p) problems.push(p);
}

/** An ffmpeg that is there but did not answer is tried again until it does. */
function retryFfmpeg() {
  if (versions.ffmpeg || !problems.includes(FFMPEG_DID_NOT_START)) return;
  const child = spawn(tools.ffmpeg, ['-hide_banner', '-version'], { windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.on('error', () => setTimeout(retryFfmpeg, 15_000).unref());
  child.on('close', (code) => {
    if (code !== 0) return void setTimeout(retryFfmpeg, 15_000).unref();
    versions.ffmpeg = out.split(/\r?\n/)[0].trim();
    problems.splice(problems.indexOf(FFMPEG_DID_NOT_START), 1);
    const p = ffmpegSrtProblem();
    if (p) problems.push(p);
    probeEncoders();
    console.log(`ffmpeg started: ${versions.ffmpeg}. Video encoder: ${encoder}`);
  });
}
if (!versions.mediamtx) {
  problems.push(
    globalThis.__LOCAL_COMMENTARY_PACKAGED__
      ? 'MediaMTX was not found. Close this window and start Local commentary again to download it.'
      : 'MediaMTX was not found. Run "node fetch-tools.mjs" next to helper.mjs.',
  );
}

/** First H.264 encoder that works here (hardware first), or LOCAL_COMMENTARY_ENCODER. */
let encoder = 'libx264';
function probeEncoders() {
  if (!versions.ffmpeg) return;
  const forced = env.LOCAL_COMMENTARY_ENCODER;
  for (const name of forced && ENCODER_ORDER.includes(forced) ? [forced] : ENCODER_ORDER) {
    const r = spawnSync(tools.ffmpeg, encoderProbeArgs(name), { windowsHide: true, timeout: 15_000 });
    if (r.status === 0) {
      encoder = name;
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// Settings: allowed sites and the key a second start uses to pass a new site on

fs.mkdirSync(DATA, { recursive: true });
const ORIGINS_FILE = path.join(DATA, 'origins.json');
const CONTROL_FILE = path.join(DATA, 'control.key');
const PIDS_FILE = path.join(DATA, 'children.json');

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};
const allowedOrigins = new Set([
  ...readJson(ORIGINS_FILE, []),
  ...(env.LOCAL_COMMENTARY_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean),
]);
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const isAllowed = (origin) => !origin || LOCAL_ORIGIN.test(origin) || allowedOrigins.has(origin);

/** https://… or a local http://… origin, as typed in a launch link. */
function cleanOrigin(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' && !LOCAL_ORIGIN.test(u.origin)) return null;
    return u.origin;
  } catch {
    return null;
  }
}

function allowOrigin(origin) {
  if (!origin || isAllowed(origin)) return;
  allowedOrigins.add(origin);
  fs.writeFileSync(ORIGINS_FILE, JSON.stringify([...allowedOrigins], null, 2));
  log(`Allowed ${origin}`);
}

// ---------------------------------------------------------------------------
// Child processes: started with the helper, stopped with it

const children = new Set();
function trackChild(child) {
  child.on('error', (err) => log(`Could not run ${child.spawnfile}: ${err.message}`));
  children.add(child);
  saveChildPids();
  child.once('exit', () => {
    children.delete(child);
    saveChildPids();
  });
  return child;
}
const saveChildPids = () => {
  try {
    fs.writeFileSync(PIDS_FILE, JSON.stringify([...children].map((c) => c.pid).filter(Boolean)));
  } catch { /* not fatal */ }
};

/** Ends processes a previous helper left running (e.g. its window was closed hard). */
function killLeftovers() {
  for (const pid of readJson(PIDS_FILE, [])) {
    if (process.platform === 'win32') {
      const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
      if (/"(ffmpeg|mediamtx)\.exe"/i.test(r.stdout ?? '')) spawnSync('taskkill', ['/PID', String(pid), '/F'], { windowsHide: true });
    } else {
      try {
        process.kill(pid, 'SIGTERM');
      } catch { /* gone */ }
    }
  }
  fs.rmSync(PIDS_FILE, { force: true });
}

function shutdown(code = 0) {
  for (const c of children) c.kill();
  fs.rmSync(PIDS_FILE, { force: true });
  process.exit(code);
}

// ---------------------------------------------------------------------------
// MediaMTX: WebRTC for the browser, loopback only, with its own random login

const mtxUser = crypto.randomBytes(8).toString('hex');
const mtxPass = crypto.randomBytes(16).toString('hex');
const rtspUrl = (p) => `rtsp://${mtxUser}:${mtxPass}@127.0.0.1:${RTSP_PORT}/${p}`;
const mtxAuth = `Basic ${Buffer.from(`${mtxUser}:${mtxPass}`).toString('base64')}`;
let mtxReady = false;

function mediamtxConfig() {
  return `# Written by Local commentary at every start; changes are lost.
logLevel: ${env.LOCAL_COMMENTARY_DEBUG ? 'debug' : 'warn'}
logDestinations: [stdout]
readTimeout: 10s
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
  - user: ${mtxUser}
    pass: ${mtxPass}
    ips: ['127.0.0.1/32', '::1/128']
    permissions:
      - action: publish
      - action: read
rtsp: true
rtspTransports: [tcp]
rtspAddress: 127.0.0.1:${RTSP_PORT}
webrtc: true
webrtcAddress: 127.0.0.1:${WEBRTC_PORT}
webrtcAllowOrigins: ['http://127.0.0.1:${PORT}']
webrtcLocalUDPAddress: 127.0.0.1:${ICE_PORT}
webrtcLocalTCPAddress: 127.0.0.1:${ICE_TCP_PORT}
webrtcIPsFromInterfaces: false
webrtcAdditionalHosts: [127.0.0.1]
webrtcICEServers2: []
paths:
  program:
  pgm:
  commentary:
  commentary2:
  camera:
  camera2:
`;
}

function startMediamtx() {
  const file = path.join(DATA, 'mediamtx.yml');
  fs.writeFileSync(file, mediamtxConfig());
  const child = trackChild(spawn(tools.mediamtx, [file], { windowsHide: true }));
  child.stdout.on('data', (d) => String(d).trim() && log(`[MediaMTX] ${String(d).trim()}`));
  child.stderr.on('data', (d) => String(d).trim() && log(`[MediaMTX] ${String(d).trim()}`));
  child.once('exit', (code) => {
    mtxReady = false;
    if (stopping) return;
    log(`MediaMTX stopped (${code}); starting it again`);
    setTimeout(startMediamtx, 2000);
  });
  // Ready once its WebRTC port answers.
  const check = async (left) => {
    try {
      await fetch(`http://127.0.0.1:${WEBRTC_PORT}/`, { signal: AbortSignal.timeout(1000) });
      mtxReady = true;
    } catch {
      if (left > 0 && child.exitCode === null) setTimeout(() => check(left - 1), 300);
    }
  };
  void check(50);
}

// ---------------------------------------------------------------------------
// ffmpeg, restarted while it is wanted (an SRT link can drop and come back)

class Supervised {
  /** @param {string[] | (() => string[])} args  a function is asked again at every (re)start */
  constructor(name, args) {
    this.name = name;
    this.args = typeof args === 'function' ? args : () => args;
    this.child = null;
    this.wanted = false;
    this.restarts = 0;
    this.stats = { state: 'stopped', error: null, input: {}, fps: null, speed: null, dropped: 0, bitrate: null, since: null, slowSince: null };
    this.tail = [];
    this.lastProgress = 0;
    this.lastOutTime = -1;
  }

  start() {
    this.wanted = true;
    if (this.child) return;
    const child = trackChild(spawn(tools.ffmpeg, this.args(), { windowsHide: true }));
    this.child = child;
    this.stats = { ...this.stats, state: 'connecting', input: {}, fps: null, speed: null, since: Date.now(), slowSince: null };
    this.lastOutTime = -1;
    this.samples = [];
    child.stdout.on('data', progressParser((b) => this.progress(b)));
    let err = '';
    child.stderr.on('data', (d) => {
      err += d;
      let i;
      while ((i = err.indexOf('\n')) >= 0) {
        const line = err.slice(0, i).trim();
        err = err.slice(i + 1);
        if (!line) continue;
        const info = parseStreamInfo(line);
        if (info && this.stats.state === 'connecting') this.stats.input[info.kind] ??= info;
        this.tail.push(line);
        if (this.tail.length > 30) this.tail.shift();
      }
    });
    child.once('exit', (code) => {
      this.child = null;
      if (!this.wanted) return void (this.stats.state = 'stopped');
      const reason = this.tail.filter((l) => /error|fail|refused|timed? ?out|rejected|invalid|denied|unknown|no such/i.test(l)).pop();
      this.stats.state = 'reconnecting';
      this.stats.error = reason ?? `ffmpeg stopped (${code})`;
      this.restarts++;
      log(`[${this.name}] stopped: ${this.stats.error}; trying again`);
      setTimeout(() => this.wanted && this.start(), 2000);
    });
  }

  progress(b) {
    const out = Number(b.out_time_us);
    if (Number.isFinite(out) && out > this.lastOutTime) {
      this.lastOutTime = out;
      this.lastProgress = Date.now();
      if (this.stats.state !== 'running') {
        this.stats.state = 'running';
        this.stats.error = null;
        this.stats.since = Date.now();
        log(`[${this.name}] running`);
      }
    }
    this.stats.fps = b.fps !== undefined ? Number(b.fps) : this.stats.fps;
    this.stats.dropped = Number(b.drop_frames) || 0;
    this.stats.bitrate = b.bitrate && b.bitrate !== 'N/A' ? b.bitrate : this.stats.bitrate;
    // Speed over the last ~5 s (ffmpeg's own figure is an average since the start).
    const now = Date.now();
    if (Number.isFinite(out)) this.samples.push([now, out]);
    while (this.samples.length > 2 && now - this.samples[0][0] > 5000) this.samples.shift();
    const [t0, o0] = this.samples[0] ?? [now, out];
    this.stats.speed = now - t0 >= 2000 ? Math.round(((out - o0) / 1000 / (now - t0)) * 100) / 100 : null;
    // Slower than real time for a while: this computer cannot keep up.
    const slow = this.stats.state === 'running' && this.stats.speed !== null && this.stats.speed < 0.95 && now - this.stats.since > 5000;
    this.stats.slowSince = slow ? (this.stats.slowSince ?? now) : null;
  }

  stop() {
    this.wanted = false;
    this.child?.kill();
  }

  view() {
    const stalled = this.stats.state === 'running' && Date.now() - this.lastProgress > 3000;
    return {
      ...this.stats,
      state: stalled ? 'stalled' : this.stats.state,
      slow: !!this.stats.slowSince && Date.now() - this.stats.slowSince > 3000,
      restarts: this.restarts,
    };
  }
}

// ---------------------------------------------------------------------------
// The session: one commentator on this computer, or two at one desk (output2)

/** @type {null | {token: string, cfg: any, program: Supervised, pgm: Supervised | null, commentary: Supervised | null, commentary2: Supervised | null, camera: Supervised | null, camera2: Supervised | null, generation: number}} */
let session = null;
let generation = 0;

// The incoming stream the commentator watches and hears ("program"), and the production's PGM, small and silent.
const programProcess = (cfg) => new Supervised('program', programArgs({ input: cfg.input, preview: cfg.preview, encoder, rtspUrl: rtspUrl('program') }));
const pgmProcess = (cfg) => new Supervised('pgm', programArgs({ input: cfg.pgm, preview: 'pip', encoder, rtspUrl: rtspUrl('pgm'), audio: false }));

function startSession(cfg) {
  stopSession();
  const token = crypto.randomBytes(24).toString('base64url');
  const program = programProcess(cfg);
  const pgm = cfg.pgm ? pgmProcess(cfg) : null;
  session = { token, cfg, program, pgm, commentary: null, commentary2: null, camera: null, camera2: null, lan: null, generation: ++generation };
  hadSession = true;
  log(
    `Session started: incoming stream from ${redactedSrtUrl(cfg.input)}${cfg.pgm ? `, PGM from ${redactedSrtUrl(cfg.pgm)}` : ''}, ` +
      `commentary to ${redactedSrtUrl(cfg.output)}${cfg.output2 ? ` and ${redactedSrtUrl(cfg.output2)}` : ''} (${cfg.preview}, ${encoder})`,
  );
  program.start();
  pgm?.start();
  // The commentary as WebRTC on this computer's network too, when the production asks for it.
  if (cfg.lanWebrtc) {
    session.lan = startLanWebrtc({
      webrtcPort: WEBRTC_PORT,
      iceTcpPort: ICE_TCP_PORT,
      auth: mtxAuth,
      path: 'commentary',
      httpPort: LAN_PORT,
      relayPort: LAN_PORT + 1,
      key: crypto.randomBytes(12).toString('base64url'),
      log,
    });
  }
  return session;
}

/** Restarts the incoming stream and PGM with the current settings; the page sees the new restart counts and reconnects. */
function restartProgram() {
  if (!session) return;
  for (const [key, make] of [['program', programProcess], ['pgm', pgmProcess]]) {
    const old = session[key];
    if (!old) continue;
    old.stop();
    session[key] = make(session.cfg);
    session[key].restarts = old.restarts + 1;
    session[key].start();
  }
}

/**
 * The page publishes: send it on to the production. With a webcam, the camera
 * is encoded by its own process from the start (so the commentary never waits
 * for a keyframe) and published to MediaMTX path "camera" with the sound, where
 * the sender picks it up. While the camera has no picture yet, the sender sends
 * black, and switches once. The second commentator ("commentary2", to output2)
 * has a camera of their own the same way ("camera2", with cfg.camera2).
 * @param {'commentary' | 'commentary2'} key
 */
function startCommentary(key = 'commentary') {
  if (!session || session[key]) return;
  const s = session;
  const { cfg } = s;
  const first = key === 'commentary';
  const camKey = first ? 'camera' : 'camera2';
  if (cfg.video === 'webcam' && (first ? cfg.camera : cfg.camera2)) {
    s[camKey] = new Supervised(camKey, cameraArgs({ encoder, rtspUrl: rtspUrl(key), outUrl: rtspUrl(camKey) }));
    s[camKey].wanted = true;
    setTimeout(() => s[camKey]?.wanted && s[camKey].start(), 1500);
  }
  const camera = () => s[camKey];
  const cameraReady = () => camera()?.stats.state === 'running';
  const commentary = new Supervised(key, () => {
    commentary.withCamera = cameraReady();
    return commentaryArgs({ output: first ? cfg.output : cfg.output2, video: cfg.video, cameraUrl: commentary.withCamera ? rtspUrl(camKey) : undefined, encoder, rtspUrl: rtspUrl(key) });
  });
  s[key] = commentary;
  commentary.stats.state = 'connecting';
  commentary.wanted = true;
  // WHIP has answered, but the browser's media reaches MediaMTX a moment later;
  // give the camera up to 8 s (it needs the browser's first keyframe and a moment to encode) to have a picture.
  const begin = Date.now();
  const waitForCamera = setInterval(() => {
    if (!commentary.wanted) return clearInterval(waitForCamera);
    const waited = Date.now() - begin;
    if (!commentary.child && waited >= 1500 && (!camera() || cameraReady() || waited >= 8000)) commentary.start();
    // Started on black because the camera was late: switch to the camera once it has a picture.
    if (commentary.child && camera() && !commentary.withCamera && cameraReady()) {
      log(`[${key}] the camera has a picture now; switching from black`);
      commentary.child.kill();
    }
    if (commentary.withCamera || (waited > 60_000 && !camera())) clearInterval(waitForCamera);
  }, 250);
}

/** @param {'commentary' | 'commentary2'} key */
function stopCommentary(key = 'commentary') {
  session?.[key]?.stop();
  if (!session) return;
  session[key] = null;
  const camKey = key === 'commentary' ? 'camera' : 'camera2';
  session[camKey]?.stop();
  session[camKey] = null;
}

function stopSession() {
  if (!session) return;
  session.program.stop();
  session.pgm?.stop();
  stopCommentary('commentary');
  stopCommentary('commentary2');
  session.lan?.stop();
  session = null;
  log('Session stopped');
}

// ---------------------------------------------------------------------------
// Closing by itself: once a session has run, Local commentary quits when no
// commentator page has checked in for QUIT_AFTER_MS and no session runs (after
// Leave, or the producer stopping the production). A page left open (e.g.
// reloaded, on its setup screen) keeps checking in, so it stays. A session whose
// page has gone silent (browser closed or crashed: no Leave arrives) is stopped
// after PAGE_SILENT_MS. LOCAL_COMMENTARY_STAY=1 keeps it running.

const QUIT_AFTER_MS = 30_000;
const PAGE_SILENT_MS = 60_000;
const STAY = env.LOCAL_COMMENTARY_STAY === '1';
let lastPageSeen = Date.now();
let hadSession = false;

setInterval(() => {
  const silent = Date.now() - lastPageSeen;
  if (session && silent > PAGE_SILENT_MS) {
    log(`The commentator page has not been heard from for ${Math.round(silent / 1000)} s`);
    stopSession();
  }
  if (!session && hadSession && !STAY && silent > QUIT_AFTER_MS) {
    console.log('No commentary session and no commentator page: Local commentary closes. The commentator page starts it again.');
    stopping = true;
    shutdown(0);
  }
}, 5000).unref();

function sessionView() {
  if (!session) return null;
  return {
    generation: session.generation,
    preview: session.cfg.preview,
    encoder,
    decoderDelay: Number(session.cfg.input.decoderDelay) || 0,
    input: redactedSrtUrl(session.cfg.input),
    output: redactedSrtUrl(session.cfg.output),
    program: session.program.view(),
    ...(session.pgm ? { pgmInput: redactedSrtUrl(session.cfg.pgm), pgm: session.pgm.view() } : {}),
    commentary: session.commentary?.view() ?? { state: 'waiting for the page', restarts: 0 },
    ...(session.cfg.output2
      ? { output2: redactedSrtUrl(session.cfg.output2), commentary2: session.commentary2?.view() ?? { state: 'waiting for the page', restarts: 0 } }
      : {}),
    ...(session.camera ? { camera: session.camera.view() } : {}),
    ...(session.camera2 ? { camera2: session.camera2.view() } : {}),
    ...(session.lan ? { lanWebrtc: session.lan.urls } : {}),
  };
}

// ---------------------------------------------------------------------------
// CPU load, sampled every 2 s

let cpu = null;
let lastCpu = os.cpus();
setInterval(() => {
  const now = os.cpus();
  let idle = 0;
  let total = 0;
  now.forEach((c, i) => {
    const before = lastCpu[i]?.times ?? c.times;
    const sum = (t) => t.user + t.nice + t.sys + t.idle + t.irq;
    idle += c.times.idle - before.idle;
    total += sum(c.times) - sum(before);
  });
  lastCpu = now;
  cpu = total > 0 ? Math.round(100 * (1 - idle / total)) : null;
}, 2000).unref();

// ---------------------------------------------------------------------------
// HTTP

const SRT_KEYS = ['mode', 'host', 'port', 'latency', 'streamId', 'passphrase', 'keyLength', 'decoderDelay', 'audioTrack'];

/** Light check of what the page sends; the server validated it when the producer saved it. */
function readEndpoint(e, what) {
  if (!e || typeof e !== 'object') throw new Error(`${what} missing`);
  const out = Object.fromEntries(SRT_KEYS.filter((k) => e[k] !== undefined).map((k) => [k, e[k]]));
  if (!['caller', 'listener', 'rendezvous'].includes(out.mode)) throw new Error(`${what}: unknown SRT mode`);
  if (!(Number.isInteger(out.port) && out.port > 0 && out.port < 65536)) throw new Error(`${what}: port`);
  if (out.mode !== 'listener' && !out.host) throw new Error(`${what}: hostname`);
  if (/[\s?#&/]/.test(String(out.host ?? ''))) throw new Error(`${what}: hostname`);
  return out;
}

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && (isAllowed(origin) || req.url === '/health')) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'origin');
    res.setHeader('access-control-allow-headers', 'authorization, content-type, if-match');
    res.setHeader('access-control-allow-methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('access-control-expose-headers', 'location, etag');
    // Chrome asks before a public site may reach this computer (Private Network Access).
    if (req.headers['access-control-request-private-network']) res.setHeader('access-control-allow-private-network', 'true');
  }
}

const send = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

async function body(req, limit = 200_000) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new Error('body too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString();
}

const bearer = (req) => (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
const sameToken = (a, b) => !!a && !!b && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Passes a WHIP/WHEP call on to MediaMTX and keeps its session URL on this helper. */
async function toMediamtx(req, res, upstreamPath, payload) {
  const r = await fetch(`http://127.0.0.1:${WEBRTC_PORT}${upstreamPath}`, {
    method: req.method,
    headers: {
      authorization: mtxAuth,
      ...(req.headers['content-type'] ? { 'content-type': req.headers['content-type'] } : {}),
      ...(req.headers['if-match'] ? { 'if-match': req.headers['if-match'] } : {}),
    },
    body: payload,
  });
  const headers = { 'cache-control': 'no-store' };
  const ct = r.headers.get('content-type');
  if (ct) headers['content-type'] = ct;
  const etag = r.headers.get('etag');
  if (etag) headers.etag = etag;
  const location = r.headers.get('location');
  if (location) headers.location = `/webrtc${new URL(location, `http://127.0.0.1:${WEBRTC_PORT}${upstreamPath}`).pathname}`;
  res.writeHead(r.status, headers);
  res.end(Buffer.from(await r.arrayBuffer()));
  return r;
}

let controlKey = '';
let stopping = false;

const server = http.createServer(async (req, res) => {
  cors(req, res);
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const origin = req.headers.origin;
  // A commentator page is open: its setup screen checks /health, the desk polls /session.
  // (Requests without an Origin come from tools and the launch hand-off, not a page.)
  if (origin && isAllowed(origin)) lastPageSeen = Date.now();
  try {
    if (url.pathname === '/health' && req.method === 'GET') {
      return send(res, 200, {
        app: 'local-commentary',
        version: VERSION,
        allowed: isAllowed(origin),
        ready: !problems.length && mtxReady,
        problems: [...problems, ...(versions.mediamtx && !mtxReady ? ['MediaMTX is starting…'] : [])],
        encoder,
        ffmpeg: versions.ffmpeg,
        mediamtx: versions.mediamtx,
        busy: !!session,
      });
    }
    // A second start (from a launch link) passes a newly allowed site on.
    if (url.pathname === '/control/allow' && req.method === 'POST' && !origin) {
      if (!sameToken(String(req.headers['x-control-key'] ?? ''), controlKey)) return send(res, 401, { error: 'wrong control key' });
      const o = cleanOrigin(JSON.parse(await body(req)).origin);
      if (!o) return send(res, 400, { error: 'bad origin' });
      allowOrigin(o);
      return send(res, 200, { ok: true });
    }
    // A newer copy, or a fresh start of a copy with a problem, takes over (never during a session).
    if (url.pathname === '/control/quit' && req.method === 'POST' && !origin) {
      if (!sameToken(String(req.headers['x-control-key'] ?? ''), controlKey)) return send(res, 401, { error: 'wrong control key' });
      if (session) return send(res, 409, { error: 'a session is running' });
      log('Another start takes over; closing.');
      send(res, 200, { ok: true });
      return void setTimeout(() => shutdown(0), 200);
    }
    if (!isAllowed(origin)) return send(res, 403, { error: `Local commentary has not been allowed for ${origin}. Start it from the commentator page.` });

    if (url.pathname === '/session') {
      if (req.method === 'POST') {
        if (problems.length) return send(res, 503, { error: problems.join(' ') });
        const cfg = JSON.parse(await body(req));
        const s = startSession({
          input: readEndpoint(cfg.input, 'Incoming stream'),
          pgm: cfg.pgm ? readEndpoint(cfg.pgm, 'PGM') : null,
          output: readEndpoint(cfg.output, 'Outgoing SRT'),
          output2: cfg.output2 ? readEndpoint(cfg.output2, 'Second outgoing SRT') : null,
          preview: ['720p', '1080p', 'passthrough'].includes(cfg.preview) ? cfg.preview : '720p',
          video: cfg.video === 'webcam' ? 'webcam' : 'none',
          lanWebrtc: cfg.lanWebrtc === true,
          camera: cfg.camera === true,
          camera2: cfg.camera2 === true,
          label: String(cfg.label ?? '').slice(0, 80),
        });
        return send(res, 201, {
          token: s.token,
          whep: '/whep',
          ...(s.pgm ? { pgmWhep: '/whep/pgm' } : {}),
          whip: '/whip',
          ...(s.cfg.output2 ? { whip2: '/whip/2' } : {}),
          session: sessionView(),
        });
      }
      if (!session || !sameToken(bearer(req), session.token)) return send(res, 401, { error: 'no such session' });
      if (req.method === 'GET') return send(res, 200, { ...sessionView(), cpu });
      if (req.method === 'DELETE') {
        stopSession();
        return send(res, 200, { ok: true });
      }
    }

    if (!session || !sameToken(bearer(req), session.token)) return send(res, 401, { error: 'no such session' });
    // The page receives video it cannot decode (a hardware encoder quirk): use software from now on.
    if (url.pathname === '/session/software-encoder' && req.method === 'POST') {
      if (encoder !== 'libx264') {
        log(`The browser could not decode ${encoder} video; using libx264 from now on`);
        encoder = 'libx264';
        restartProgram();
      }
      return send(res, 200, { encoder });
    }
    if (!mtxReady) return send(res, 503, { error: 'MediaMTX is not running' });
    if (url.pathname === '/whep' && req.method === 'POST') {
      return void (await toMediamtx(req, res, '/program/whep', await body(req)));
    }
    if (url.pathname === '/whep/pgm' && req.method === 'POST') {
      if (!session.pgm) return send(res, 404, { error: 'this production has no PGM feed' });
      return void (await toMediamtx(req, res, '/pgm/whep', await body(req)));
    }
    if (url.pathname === '/whip' && req.method === 'POST') {
      const r = await toMediamtx(req, res, '/commentary/whip', await body(req));
      // The browser is publishing: send it on to the production.
      if (r.ok) startCommentary('commentary');
      return;
    }
    if (url.pathname === '/whip/2' && req.method === 'POST') {
      if (!session.cfg.output2) return send(res, 404, { error: 'this session has no second commentator' });
      const r = await toMediamtx(req, res, '/commentary2/whip', await body(req));
      if (r.ok) startCommentary('commentary2');
      return;
    }
    const w = url.pathname.match(/^\/webrtc(\/(program|pgm|commentary2?)\/(whep|whip)\/[\w-]+)$/);
    if (w && (req.method === 'PATCH' || req.method === 'DELETE')) {
      const r = await toMediamtx(req, res, w[1], req.method === 'PATCH' ? await body(req) : undefined);
      if (req.method === 'DELETE' && w[2].startsWith('commentary') && r.ok) stopCommentary(w[2]);
      return;
    }
    send(res, 404, { error: 'not found' });
  } catch (err) {
    if (!res.headersSent) send(res, 400, { error: String(err.message ?? err) });
  }
});

// ---------------------------------------------------------------------------
// Start

const launchArg = process.argv.indexOf('--launch');
const launchOrigin = launchArg > 0 ? cleanOrigin(new URL(process.argv[launchArg + 1] ?? 'x:').searchParams.get('origin')) : null;

/**
 * A request to the copy already running here, JSON in and out (null on failure).
 * node:http without keep-alive, not fetch(): a packaged program that quits with a
 * fetch() connection still open trips a libuv assertion on Windows.
 */
function toRunningCopy(method, pathname, headers = {}, payload) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: pathname, headers, agent: false }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => {
        try {
          resolve(JSON.parse(text));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.end(payload);
  });
}

let takingOver = false;
server.on('error', async (err) => {
  if (err.code !== 'EADDRINUSE') throw err;
  // Already running: hand the site from the launch link to it and quit.
  const health = await toRunningCopy('GET', '/health');
  if (health?.app === 'local-commentary') {
    const control = { 'x-control-key': fs.readFileSync(CONTROL_FILE, 'utf8').trim(), 'content-type': 'application/json' };
    // An older copy, or one stuck with a problem (e.g. ffmpeg held by antivirus at its start),
    // is replaced by this one when it has no session: a new start then always helps.
    const older = compareVersions(VERSION, health.version) > 0;
    if (!takingOver && !health.busy && (older || (!health.ready && health.problems?.some((p) => !/starting/i.test(p))))) {
      const r = await toRunningCopy('POST', '/control/quit', control);
      if (r?.ok) {
        takingOver = true;
        console.log(older ? `Replacing the running Local commentary ${health.version}…` : 'Restarting Local commentary…');
        for (let i = 0; i < 40; i++) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          if (!(await toRunningCopy('GET', '/health'))) break;
        }
        return void server.listen(PORT, '127.0.0.1');
      }
      if (older) console.log(`Local commentary ${health.version} is running and could not be replaced. Close its window, then start again.`);
    }
    if (launchOrigin) await toRunningCopy('POST', '/control/allow', control, JSON.stringify({ origin: launchOrigin }));
    console.log(`Local commentary ${health.version} is already running.`);
    process.exit(0);
  }
  console.error(`Port ${PORT} is used by another program. Set LOCAL_COMMENTARY_PORT to another number (the commentator page expects 8930).`);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  controlKey = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(CONTROL_FILE, controlKey);
  if (launchOrigin) allowOrigin(launchOrigin);
  killLeftovers();
  probeEncoders();
  console.log(`Local commentary ${VERSION} on http://127.0.0.1:${PORT}`);
  console.log(`  ffmpeg:   ${versions.ffmpeg ?? 'NOT FOUND'}${versions.ffmpeg ? ` (${tools.ffmpeg})` : ''}`);
  console.log(`  MediaMTX: ${versions.mediamtx ?? 'NOT FOUND'}${versions.mediamtx ? ` (${tools.mediamtx})` : ''}`);
  console.log(`  Video encoder: ${encoder}${encoder === 'libx264' ? ' (software; no hardware encoder found)' : ' (hardware)'}`);
  console.log(`  Allowed sites: local pages${allowedOrigins.size ? `, ${[...allowedOrigins].join(', ')}` : ''}`);
  problems.forEach((p) => console.log(`  PROBLEM: ${p}`));
  if (versions.mediamtx) startMediamtx();
  setTimeout(retryFfmpeg, 5_000).unref();
  console.log('Keep this window open while you commentate. Close it (or press Ctrl+C) to stop.');
});

// Closing the console window arrives as SIGHUP on Windows.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    stopping = true;
    shutdown(0);
  });
}
