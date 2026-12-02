// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Local commentary: SRT URLs and ffmpeg command lines built from the
 * producer's SRT fields, and the server's validation of those fields.
 */
import { describe, expect, test } from 'vitest';
import { ENCODERS, ENCODER_ORDER, cameraArgs, commentaryArgs, parseStreamInfo, programArgs, progressParser, redactedSrtUrl, srtUrl } from '../local-commentary/ffmpeg-args.mjs';
import { validatePreset, validateSrtEndpoint } from '../server/productions.mjs';

const q = (url) => Object.fromEntries(new URL(url.replace(/^srt:/, 'http:')).searchParams);

describe('SRT URL', () => {
  test('caller with the basic fields; latency in microseconds', () => {
    const url = srtUrl({ mode: 'caller', host: 'vmix.local', port: 9000, latency: 200 });
    expect(url.startsWith('srt://vmix.local:9000?')).toBe(true);
    expect(q(url)).toEqual({ mode: 'caller', latency: '200000', transtype: 'live' });
  });

  test('listener without a host listens on every address', () => {
    expect(srtUrl({ mode: 'listener', port: 9001 })).toMatch(/^srt:\/\/0\.0\.0\.0:9001\?mode=listener/);
  });

  test('passphrase, key length and StreamID are encoded so ffmpeg decodes them back', () => {
    const url = srtUrl({ mode: 'caller', host: '10.0.0.5', port: 9000, passphrase: 'very secret&pass', keyLength: 32, streamId: '#!::r=live/cam1,m=request' });
    expect(url).not.toMatch(/\+/); // ffmpeg would keep a + literally
    expect(q(url)).toMatchObject({ passphrase: 'very secret&pass', pbkeylen: '32', streamid: '#!::r=live/cam1,m=request' });
    expect(redactedSrtUrl({ mode: 'caller', host: 'h', port: 1, passphrase: 'very secret&pass' })).toMatch(/passphrase=\*\*\*/);
  });

  test('key length is only sent with a passphrase; rendezvous binds the same port', () => {
    expect(q(srtUrl({ mode: 'caller', host: 'h', port: 1, keyLength: 16 })).pbkeylen).toBeUndefined();
    expect(q(srtUrl({ mode: 'rendezvous', host: 'h', port: 7000 }))).toMatchObject({ localport: '7000', localip: '0.0.0.0' });
    expect(srtUrl({ mode: 'caller', host: 'fd00::5', port: 9000 })).toMatch(/^srt:\/\/\[fd00::5\]:9000\?/);
  });
});

describe('ffmpeg command lines', () => {
  const input = { mode: 'caller', host: 'h', port: 9000, latency: 200, audioTrack: 2 };
  const output = { mode: 'caller', host: 'h', port: 9001, latency: 200, audioTrack: 1 };

  test('program: 720p by default, hardware decode, chosen audio track, Opus, RTSP out', () => {
    const a = programArgs({ input, encoder: 'libx264', rtspUrl: 'rtsp://u:p@127.0.0.1:8931/program' });
    expect(a.join(' ')).toMatch(/scale=-2:'min\(720,ih\)'/);
    expect(a).toContain('-hwaccel');
    expect(a.slice(a.indexOf('-map'), a.indexOf('-map') + 4)).toEqual(['-map', '0:v:0?', '-map', '0:a:1?']);
    expect(a).toContain('libopus');
    expect(a.at(-1)).toBe('rtsp://u:p@127.0.0.1:8931/program');
    // No B-frames for WebRTC.
    expect(a.join(' ')).toMatch(/-tune zerolatency/);
  });

  test('encoders: every system has a hardware choice, x264 is the last resort; none makes B-frames', () => {
    expect(ENCODER_ORDER).toEqual(expect.arrayContaining(['h264_videotoolbox', 'h264_nvenc', 'h264_qsv', 'h264_amf']));
    expect(ENCODER_ORDER.at(-1)).toBe('libx264');
    for (const name of ENCODER_ORDER) {
      const a = ENCODERS[name];
      expect(a[1]).toBe(name);
      expect(a.includes('-bf') ? a[a.indexOf('-bf') + 1] : a.includes('zerolatency') && '0').toBe('0');
    }
    expect(programArgs({ input, encoder: 'h264_videotoolbox', rtspUrl: 'r' }).join(' ')).toMatch(/h264_videotoolbox -realtime 1/);
  });

  test('program: 1080p and passthrough', () => {
    expect(programArgs({ input, preview: '1080p', rtspUrl: 'r' }).join(' ')).toMatch(/min\(1080,ih\)/);
    const pass = programArgs({ input, preview: 'passthrough', rtspUrl: 'r' });
    expect(pass.join(' ')).toMatch(/-c:v copy/);
    expect(pass).not.toContain('-hwaccel');
  });

  test('PGM for the picture-in-picture: 360p, picture only', () => {
    const a = programArgs({ input, preview: 'pip', rtspUrl: 'rtsp://x/pgm', audio: false });
    expect(a.join(' ')).toMatch(/min\(360,ih\)/);
    expect(a).toContain('-an');
    expect(a).not.toContain('libopus');
    expect(a.filter((x) => x === '-map')).toHaveLength(1);
  });

  test('commentary: audio only, AAC in MPEG-TS over SRT; a wait never becomes delay', () => {
    const a = commentaryArgs({ output, rtspUrl: 'rtsp://x/commentary' });
    expect(a).toContain('-vn');
    expect(a.join(' ')).toMatch(/-c:a aac .* -f mpegts/);
    expect(a.at(-1)).toBe(srtUrl(output));
    // Wall-clock timestamps on every input, kept in step but counted from zero (vMix), and late sound dropped.
    expect(a.join(' ')).toMatch(/-use_wallclock_as_timestamps 1 -rtsp_transport tcp/);
    expect(a.join(' ')).toContain('-copyts -start_at_zero');
    expect(a.join(' ')).toMatch(/-filter:a:0 aresample=async=1:min_hard_comp=0\.1/);
  });

  test('commentary on audio track 3: two silent tracks first, the late-sound filter on track 3', () => {
    const a = commentaryArgs({ output: { ...output, audioTrack: 3 }, rtspUrl: 'r' }).join(' ');
    expect(a.match(/anullsrc/g)).toHaveLength(2);
    expect(a.match(/-use_wallclock_as_timestamps 1/g)).toHaveLength(3);
    expect(a).toMatch(/-map 1:a -map 2:a -map 0:a:0/);
    expect(a).toMatch(/-filter:a:2 aresample/);
  });

  test('commentary with webcam: the camera process\'s picture copied, or black without it', () => {
    const cam = commentaryArgs({ output, video: 'webcam', cameraUrl: 'rtsp://x/camera', encoder: 'h264_nvenc', rtspUrl: 'r' }).join(' ');
    // One input: the camera process's stream, which carries the sound too.
    expect(cam).toMatch(/-use_wallclock_as_timestamps 1 -rtsp_transport tcp .* -i rtsp:\/\/x\/camera/);
    expect(cam.match(/ -i /g)).toHaveLength(1);
    expect(cam).toMatch(/-map 0:v:0 -map 0:a:0/);
    expect(cam).toMatch(/-c:v copy/);
    expect(cam).not.toMatch(/nvenc/);
    const black = commentaryArgs({ output, video: 'webcam', rtspUrl: 'r' }).join(' ');
    expect(black).toMatch(/color=c=black/);
    expect(black).toMatch(/-map 1:v -map 0:a:0/);
  });

  test('camera: its own process, 720p25 H.264 published back to MediaMTX', () => {
    const a = cameraArgs({ encoder: 'h264_nvenc', rtspUrl: 'rtsp://x/commentary', outUrl: 'rtsp://x/camera' }).join(' ');
    expect(a).toMatch(/-map 0:v:0 -map 0:a:0 -c:a copy/);
    expect(a).toMatch(/fps=25/);
    expect(a).toMatch(/h264_nvenc/);
    expect(a).toMatch(/dump_extra/);
    expect(a).toMatch(/-f rtsp -rtsp_transport tcp rtsp:\/\/x\/camera$/);
  });

  test('progress and stream info parsing', () => {
    const blocks = [];
    const feed = progressParser((b) => blocks.push(b));
    feed('frame=10\nfps=50.0\nout_time_us=200000\nspe');
    feed('ed=1.01x\nprogress=continue\n');
    expect(blocks).toEqual([{ frame: '10', fps: '50.0', out_time_us: '200000', speed: '1.01x', progress: 'continue' }]);
    expect(parseStreamInfo('  Stream #0:0[0x100]: Video: hevc (Main) ([36][0][0][0] / 0x0024), yuv420p(tv), 1920x1080 [SAR 1:1 DAR 16:9], 50 fps, 50 tbr, 90k tbn'))
      .toEqual({ kind: 'video', codec: 'hevc', width: 1920, height: 1080, fps: 50 });
    expect(parseStreamInfo('  Stream #0:1[0x101](und): Audio: aac (LC) ([15][0][0][0] / 0x000F), 48000 Hz, stereo, fltp, 130 kb/s'))
      .toEqual({ kind: 'audio', codec: 'aac', rate: 48000, layout: 'stereo' });
  });
});

describe('server validation of SRT productions', () => {
  const srt = (extra = {}) => ({
    input: { mode: 'caller', host: '10.0.0.5', port: 9000 },
    outputs: [{ mode: 'caller', host: '10.0.0.5', port: 9001 }],
    ...extra,
  });
  const preset = (extra = {}) => ({ name: 'srt_show', positions: 1, startsAt: new Date().toISOString(), transport: 'srt', srt: srt(), ...extra });

  test('defaults: latency 200, no EOLPC content, never activated', () => {
    const p = validatePreset({ ...preset(), autoActivate: true });
    expect(p.transport).toBe('srt');
    expect(p.autoActivate).toBe(false);
    expect(p.content.sources).toEqual([]);
    expect(p.srt.input).toMatchObject({ mode: 'caller', latency: 200, keyLength: 0, decoderDelay: 0, audioTrack: 1 });
    expect(p.srt.outputs[0]).not.toHaveProperty('decoderDelay');
    expect(p.srt.preview).toBe('720p');
    expect(p.srt.video).toBe('none');
    expect(p.srt.lanWebrtc).toBe(false);
    expect(validatePreset(preset({ srt: srt({ lanWebrtc: true }) })).srt.lanWebrtc).toBe(true);
    expect(validatePreset(preset({ srt: srt({ lanWebrtc: 'yes' }) })).srt.lanWebrtc).toBe(false);
  });

  test('an EOLPC production still needs a source', () => {
    expect(() => validatePreset({ ...preset(), transport: undefined })).toThrow(/source/);
  });

  test('one outgoing SRT per position', () => {
    expect(() => validatePreset(preset({ positions: 2 }))).toThrow(/every position/);
  });

  test('bad fields are refused with the field named', () => {
    const bad = (e) => () => validateSrtEndpoint({ mode: 'caller', host: 'h', port: 9000, ...e }, 'Incoming program', { incoming: true });
    expect(bad({ host: '' })).toThrow(/hostname is required/);
    expect(bad({ host: 'a b' })).toThrow(/hostname/);
    expect(bad({ port: 70000 })).toThrow(/port/);
    expect(bad({ mode: 'push' })).toThrow(/type/);
    expect(bad({ passphrase: 'short' })).toThrow(/10–79/);
    expect(bad({ keyLength: 20 })).toThrow(/key length/);
    expect(bad({ latency: 5 })).toThrow(/latency/);
    expect(bad({ decoderDelay: 9000 })).toThrow(/decoder delay/);
    expect(bad({ audioTrack: 0 })).toThrow(/audio track/);
    // Listener needs no host.
    expect(validateSrtEndpoint({ mode: 'listener', port: 9000 }, 'x').host).toBe('');
  });
});
