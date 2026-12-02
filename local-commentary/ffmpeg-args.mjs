// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * ffmpeg command lines for Local commentary, built from the SRT settings the
 * producer filled in (the same fields as vMix's SRT input/output dialog).
 *
 *   program     SRT from the production ──► 720p/1080p H.264 + Opus ──► MediaMTX (RTSP) ──► browser (WHEP)
 *   commentary  browser (WHIP) ──► MediaMTX (RTSP) ──► AAC (+ H.264 webcam) in MPEG-TS ──► SRT to the production
 *
 * Pure functions, so they can be tested without ffmpeg.
 */

/** SRT endpoint as stored with the production (see server/productions.mjs). */
export const SRT_DEFAULTS = { mode: 'caller', host: '', port: 0, latency: 200, streamId: '', passphrase: '', keyLength: 0, decoderDelay: 0, audioTrack: 1 };

/** srt:// URL for ffmpeg's libsrt protocol. ffmpeg wants latency in microseconds. */
export function srtUrl(endpoint) {
  const e = { ...SRT_DEFAULTS, ...endpoint };
  const host = e.mode === 'listener' ? e.host || '0.0.0.0' : e.host;
  const q = new URLSearchParams({ mode: e.mode, latency: String(Math.round(e.latency * 1000)), transtype: 'live' });
  if (e.passphrase) {
    q.set('passphrase', e.passphrase);
    if (e.keyLength) q.set('pbkeylen', String(e.keyLength));
  }
  if (e.streamId) q.set('streamid', e.streamId);
  // Rendezvous: both ends send from and to the same port.
  if (e.mode === 'rendezvous') {
    q.set('localip', '0.0.0.0');
    q.set('localport', String(e.port));
  }
  // ffmpeg URL-decodes passphrase and streamid; URLSearchParams writes spaces as +.
  return `srt://${host.includes(':') ? `[${host}]` : host}:${e.port}?${q.toString().replace(/\+/g, '%20')}`;
}

/** Same URL with the passphrase hidden, for logs and the page. */
export const redactedSrtUrl = (endpoint) => srtUrl(endpoint).replace(/passphrase=[^&]*/, 'passphrase=***');

/**
 * H.264 encoders, best first. Every option set avoids B-frames (WebRTC cannot
 * play them) and keeps encoder delay low. The helper probes them at start and
 * uses the first that works on this computer; if the browser cannot decode
 * what a hardware encoder makes, the page asks for libx264 instead.
 * (NVENC's -tune ll / ull make streams Chrome receives but never decodes.)
 */
export const ENCODERS = {
  // -forced-idr: NVENC otherwise turns forced keyframes into I-frames, with an IDR only every 250 frames.
  h264_nvenc: ['-c:v', 'h264_nvenc', '-preset', 'p2', '-zerolatency', '1', '-bf', '0', '-profile:v', 'baseline', '-forced-idr', '1'],
  h264_qsv: ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-bf', '0', '-look_ahead', '0', '-async_depth', '1', '-profile:v', 'baseline'],
  h264_amf: ['-c:v', 'h264_amf', '-usage', 'ultralowlatency', '-bf', '0', '-profile:v', 'constrained_baseline'],
  // macOS (Apple silicon and Intel Macs): Apple's VideoToolbox, in real-time mode.
  h264_videotoolbox: ['-c:v', 'h264_videotoolbox', '-realtime', '1', '-allow_sw', '0', '-bf', '0', '-profile:v', 'baseline'],
  libx264: ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-profile:v', 'baseline'],
};
// An encoder this ffmpeg or computer lacks fails its probe in a moment, so one list serves every system.
export const ENCODER_ORDER = ['h264_videotoolbox', 'h264_nvenc', 'h264_qsv', 'h264_amf', 'libx264'];

/** Picture sent to the commentator's browser. */
export const PREVIEWS = {
  '720p': { height: 720, bitrate: 6000 },
  '1080p': { height: 1080, bitrate: 10000 },
  passthrough: null, // the production already sends H.264 without B-frames
  // The PGM, shown small over the incoming stream (picture-in-picture).
  pip: { height: 360, bitrate: 1500 },
};

const videoRate = (kbps) => ['-b:v', `${kbps}k`, '-maxrate', `${kbps}k`, '-bufsize', `${Math.round(kbps / 2)}k`];
// SPS/PPS before every keyframe, so a browser that joins (or rejoins) later can start decoding.
const INLINE_HEADERS = ['-bsf:v', 'dump_extra=freq=keyframe'];
// A keyframe every second, so a (re)connecting browser shows a picture quickly.
const KEYFRAMES = ['-force_key_frames', 'expr:gte(t,n_forced*1)'];
const LOW_DELAY_INPUT = ['-fflags', 'nobuffer', '-flags', 'low_delay', '-probesize', '2000000', '-analyzeduration', '1000000'];
const PROGRESS = ['-nostdin', '-hide_banner', '-loglevel', 'info', '-nostats', '-progress', 'pipe:1', '-stats_period', '1'];

/**
 * Program: SRT in → RTSP publish to MediaMTX.
 * @param {object} o
 * @param {object} o.input        SRT endpoint (audioTrack picks the audio track to hear)
 * @param {'720p'|'1080p'|'passthrough'|'pip'} o.preview
 * @param {string} o.encoder      key of ENCODERS
 * @param {string} o.rtspUrl      where to publish
 * @param {boolean} [o.audio]     false: picture only (the PGM in the picture-in-picture is not heard)
 */
export function programArgs({ input, preview = '720p', encoder = 'libx264', rtspUrl, audio = true }) {
  const p = PREVIEWS[preview] === undefined ? PREVIEWS['720p'] : PREVIEWS[preview];
  const track = Math.max(1, Number(input.audioTrack) || 1);
  const video = p
    ? [
        // Only ever scale down; keep the source's frame rate (50p stays 50p).
        '-vf', `scale=-2:'min(${p.height},ih)':flags=bilinear,format=yuv420p`,
        ...ENCODERS[encoder],
        ...videoRate(p.bitrate),
        ...KEYFRAMES,
        ...INLINE_HEADERS,
      ]
    : ['-c:v', 'copy', ...INLINE_HEADERS];
  return [
    ...PROGRESS,
    ...LOW_DELAY_INPUT,
    // Hardware decoding when the GPU has it (HEVC included); software otherwise.
    ...(p ? ['-hwaccel', 'auto'] : []),
    '-i', srtUrl(input),
    '-map', '0:v:0?',
    ...(audio ? ['-map', `0:a:${track - 1}?`] : []),
    ...video,
    ...(audio
      ? ['-c:a', 'libopus', '-b:a', '128k', '-ar', '48000', '-ac', '2', '-application', 'lowdelay', '-frame_duration', '10']
      : ['-an']),
    '-f', 'rtsp', '-rtsp_transport', 'tcp', rtspUrl,
  ];
}

/**
 * The commentator's camera: the browser's picture (RTSP from MediaMTX) → 720p25
 * H.264, with the browser's sound passed through unchanged, published back to
 * MediaMTX (path "camera"). Runs on its own from the moment the browser
 * publishes, so the commentary never waits for the camera's next keyframe, and
 * nothing the SRT connection does can hold it up. The sender then reads this
 * one stream (two live inputs would have to be kept in step, which delays).
 */
export function cameraArgs({ encoder = 'libx264', rtspUrl, outUrl }) {
  return [
    ...PROGRESS,
    '-rtsp_transport', 'tcp', ...LOW_DELAY_INPUT, '-i', rtspUrl,
    '-map', '0:v:0', '-map', '0:a:0', '-c:a', 'copy',
    '-vf', "scale=-2:'min(720,ih)',fps=25,format=yuv420p",
    ...ENCODERS[encoder],
    ...videoRate(3000),
    // An IDR every second (25 frames) with any encoder: the sender copies this
    // stream and can only start at one, and the sound waits until it does.
    '-g', '25',
    ...KEYFRAMES,
    ...INLINE_HEADERS,
    '-f', 'rtsp', '-rtsp_transport', 'tcp', outUrl,
  ];
}

// Timestamps from this computer's clock when the data is read. Whatever piled up
// while ffmpeg waited (for the SRT receiver, say) is then all "now", and
// aresample drops it instead of sending it late for the rest of the connection.
const WALLCLOCK = ['-use_wallclock_as_timestamps', '1'];
const DROP_LATE_AUDIO = 'aresample=async=1:min_hard_comp=0.100000';

/**
 * Commentary: the browser's sound (RTSP from MediaMTX) and, with a webcam, the
 * picture from cameraArgs (UDP) → MPEG-TS over SRT. Sound never waits for the
 * picture, and a wait for the receiver never turns into delay.
 * @param {object} o
 * @param {object} o.output       SRT endpoint (audioTrack = the track carrying the commentary; earlier ones are silent)
 * @param {'none'|'webcam'} o.video
 * @param {string} [o.cameraUrl]  the camera's finished picture with the sound (cameraArgs, RTSP), read
 *                                instead of rtspUrl; without it, a black picture
 * @param {string} o.encoder      for the black picture
 * @param {string} o.rtspUrl      where to read the browser's sound
 */
export function commentaryArgs({ output, video = 'none', cameraUrl, encoder = 'libx264', rtspUrl }) {
  const track = Math.max(1, Number(output.audioTrack) || 1);
  const withCamera = video === 'webcam' && !!cameraUrl;
  const inputs = [...WALLCLOCK, '-rtsp_transport', 'tcp', ...LOW_DELAY_INPUT, '-i', withCamera ? cameraUrl : rtspUrl];
  const maps = [];
  let next = 1;
  // Silent stereo tracks before the commentary track.
  for (let i = 1; i < track; i++) {
    inputs.push(...WALLCLOCK, '-re', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
    maps.push('-map', `${next++}:a`);
  }
  maps.push('-map', '0:a:0');
  let videoOut = ['-vn'];
  if (withCamera) {
    // Already H.264 with SPS/PPS in the session description, so it opens at once.
    maps.unshift('-map', '0:v:0');
    videoOut = ['-c:v', 'copy'];
  } else if (video === 'webcam') {
    // Receivers that expect a picture get black while there is no camera.
    inputs.push(...WALLCLOCK, '-re', '-f', 'lavfi', '-i', 'color=c=black:s=1280x720:r=25');
    maps.unshift('-map', `${next++}:v`);
    videoOut = ['-vf', 'format=yuv420p', ...ENCODERS[encoder], ...videoRate(1000), ...KEYFRAMES];
  }
  return [
    ...PROGRESS,
    ...inputs,
    // Every input is on the same clock, so keep its timestamps as they are, but
    // counted from the start: vMix never decodes a stream whose timestamps are the
    // clock's own (seconds since 1970), while ffmpeg and OBS play it.
    '-copyts', '-start_at_zero',
    ...maps,
    ...videoOut,
    `-filter:a:${track - 1}`, DROP_LATE_AUDIO,
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-f', 'mpegts', '-flush_packets', '1', '-muxdelay', '0', '-muxpreload', '0',
    srtUrl(output),
  ];
}

/** Arguments for checking that an encoder works on this computer. */
export const encoderProbeArgs = (encoder) => [
  '-nostdin', '-hide_banner', '-loglevel', 'error',
  '-f', 'lavfi', '-i', 'color=c=black:s=1280x720:r=25', '-frames:v', '10',
  '-vf', 'format=yuv420p', ...ENCODERS[encoder], '-f', 'null', '-',
];

/** Parses the key=value blocks of `-progress pipe:1`; calls onBlock at each "progress=". */
export function progressParser(onBlock) {
  let buf = '';
  let block = {};
  return (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      const eq = line.indexOf('=');
      if (eq < 0) continue;
      const k = line.slice(0, eq);
      const v = line.slice(eq + 1);
      block[k] = v;
      if (k === 'progress') {
        onBlock(block);
        block = {};
      }
    }
  };
}

/** "Stream #0:0[0x100]: Video: hevc (Main) (...), yuv420p(tv), 1920x1080, 50 fps" → { codec, width, height, fps } */
export function parseStreamInfo(line) {
  const v = line.match(/Stream #0:\d+\S*: Video: (\w+).*?(\d{2,5})x(\d{2,5})(?:.*?([\d.]+) fps)?/);
  if (v) return { kind: 'video', codec: v[1], width: Number(v[2]), height: Number(v[3]), fps: v[4] ? Number(v[4]) : null };
  const a = line.match(/Stream #0:\d+\S*: Audio: (\w+).*?(\d+) Hz, ([\w.()]+)/);
  if (a) return { kind: 'audio', codec: a[1], rate: Number(a[2]), layout: a[3] };
  return null;
}
