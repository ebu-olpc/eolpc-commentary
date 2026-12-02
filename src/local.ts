// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Local commentary: the helper program on the commentator's own computer that
 * connects a local SRT production (vMix, an OB van, an encoder) to this page.
 * It turns the production's SRT program into WebRTC for the page (WHEP) and
 * the page's commentary (WHIP) back into SRT. See local-commentary/helper.mjs.
 */
import type { SrtEndpoint } from './srt-form';
import { whepPlay, whipPublish, type WebRtcSession } from './whip-whep';

// 8930, unless the link says otherwise (&lcport=…, for a computer where 8930 is taken).
const lcport = new URLSearchParams(window.location.search).get('lcport');
export const HELPER_URL = `http://127.0.0.1:${lcport && /^\d{4,5}$/.test(lcport) ? lcport : '8930'}`;

/** This position's SRT settings, from the commentary server. */
export interface SrtConfig {
  production: string;
  /** The incoming stream the commentator watches and hears. */
  input: SrtEndpoint;
  /** The production's PGM, shown small and silent over the incoming stream (picture-in-picture). */
  pgm?: SrtEndpoint | null;
  output: SrtEndpoint;
  preview: '720p' | '1080p' | 'passthrough';
  video: 'none' | 'webcam';
  /** Also offer the commentary as WebRTC on this computer's local network. */
  lanWebrtc?: boolean;
}

export interface HelperHealth {
  app: 'local-commentary';
  version: string;
  /** This site may use it. */
  allowed: boolean;
  ready: boolean;
  problems: string[];
  encoder: string;
  busy: boolean;
}

export interface ProcessStats {
  state: string;
  error: string | null;
  input?: { video?: { codec: string; width: number; height: number; fps: number | null }; audio?: { codec: string; rate: number; layout: string } };
  fps?: number | null;
  speed?: number | null;
  dropped?: number;
  slow?: boolean;
  restarts: number;
  since?: number | null;
}

export interface HelperStats {
  generation: number;
  preview: string;
  encoder: string;
  input: string;
  output: string;
  program: ProcessStats;
  pgmInput?: string;
  pgm?: ProcessStats;
  commentary: ProcessStats;
  /** The second commentator at this computer (a desk for two). */
  output2?: string;
  commentary2?: ProcessStats;
  cpu: number | null;
  /** Player addresses of the commentary as WebRTC on the local network (one per network address). */
  lanWebrtc?: string[];
}

/** Is Local commentary running on this computer? null when it is not. */
export async function probeHelper(): Promise<HelperHealth | null> {
  try {
    const res = await fetch(`${HELPER_URL}/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await res.json()) as HelperHealth;
    return body.app === 'local-commentary' ? body : null;
  } catch {
    return null;
  }
}

/**
 * Starts Local commentary through its opencommentary: link, allowing this site.
 * The link opens in a new tab of its own, which Chrome closes once the program
 * starts. Launched from the page itself (or a frame in it), Chrome closed the
 * commentator tab instead (seen after its "Open start.cmd?" question).
 */
export function launchHelper(): void {
  const a = document.createElement('a');
  a.href = `opencommentary://start?origin=${encodeURIComponent(window.location.origin)}`;
  a.target = '_blank';
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
}

/** The program files this server offers (server/downloads.mjs). */
export interface DownloadInfo {
  version: string;
  state: 'off' | 'missing' | 'building' | 'ready' | 'failed';
  files: { system: string; file: string; size: number }[];
}

export async function fetchDownloads(): Promise<DownloadInfo | null> {
  try {
    const res = await fetch('/download/local-commentary');
    return res.ok ? ((await res.json()) as DownloadInfo) : null;
  } catch {
    return null;
  }
}

/** The program file per system (local-commentary/package/build.mjs). */
export const PROGRAM_FILE = {
  'windows-x64': 'LocalCommentary-windows-x64.exe',
  'linux-x64': 'local-commentary-linux-x64',
  'linux-arm64': 'local-commentary-linux-arm64',
} as const;

/** This computer's system as the program files name it; null for macOS (no program file yet). */
export function thisSystem(): 'windows-x64' | 'linux-x64' | 'linux-arm64' | null {
  const ua = navigator.userAgent;
  if (/Windows/.test(ua)) return 'windows-x64';
  if (/Mac OS X|Macintosh/.test(ua)) return null;
  return /aarch64|arm64/i.test(ua) ? 'linux-arm64' : 'linux-x64';
}

export function fetchSrtConfig(commentatorToken: string): Promise<SrtConfig> {
  return fetch('/commentator-api/srt', { headers: { 'x-commentator-token': commentatorToken } }).then(async (res) => {
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    return body as SrtConfig;
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class LocalCommentary {
  private token = '';
  private publish?: WebRtcSession;
  private publish2?: WebRtcSession;
  /** The incoming stream and the PGM, each kept open while the session runs. */
  private players: Record<'program' | 'pgm', { ret?: WebRtcSession; restarts: number }> = {
    program: { restarts: -1 },
    pgm: { restarts: -1 },
  };
  private stopped = false;
  /** The PGM is played (for the picture-in-picture). */
  hasPgm = false;
  lastStats: HelperStats | null = null;

  /** output2: the second commentator's outgoing SRT, at a desk for two on this computer; camera2: with their camera. */
  constructor(
    private readonly cfg: SrtConfig,
    private readonly camera: boolean,
    private readonly output2?: SrtEndpoint,
    private readonly camera2 = false,
  ) {}

  private async call(method: string, path: string, body?: unknown): Promise<Response> {
    return fetch(`${HELPER_URL}${path}`, {
      method,
      // Leaving must reach the helper even while the page closes.
      keepalive: method === 'DELETE',
      headers: {
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  /**
   * Starts the SRT connections, publishes the commentary and keeps the incoming
   * stream (and the PGM, if any) playing: each is opened again whenever its SRT
   * link reconnects. publishStream2: the second commentator's commentary (with output2).
   */
  async connect(
    publishStream: MediaStream,
    onReturn: (stream: MediaStream | null) => void,
    onPgm?: (stream: MediaStream | null) => void,
    publishStream2?: MediaStream,
  ): Promise<void> {
    const res = await this.call('POST', '/session', {
      input: this.cfg.input,
      pgm: this.cfg.pgm ?? null,
      output: this.cfg.output,
      ...(this.output2 ? { output2: this.output2 } : {}),
      preview: this.cfg.preview,
      video: this.cfg.video,
      camera: this.camera,
      camera2: this.camera2,
      lanWebrtc: this.cfg.lanWebrtc === true,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Local commentary: ${body.error ?? `HTTP ${res.status}`}`);
    this.token = body.token;
    this.publish = await whipPublish(publishStream, { url: `${HELPER_URL}/whip`, token: this.token, iceServers: [], monoHint: false });
    if (this.output2 && publishStream2) {
      // A Local commentary older than 0.4.0 knows only one commentator.
      if (!body.whip2) throw new Error('Local commentary on this computer is too old for two commentators: download it again from this page.');
      this.publish2 = await whipPublish(publishStream2, { url: `${HELPER_URL}${body.whip2}`, token: this.token, iceServers: [], monoHint: false });
    }
    // An older Local commentary has no PGM: then there is none to show.
    this.hasPgm = !!body.pgmWhep && !!onPgm;
    void this.keepPlaying(onReturn, this.hasPgm ? onPgm : undefined);
  }

  private async keepPlaying(onReturn: (stream: MediaStream | null) => void, onPgm?: (stream: MediaStream | null) => void): Promise<void> {
    let openedAt = 0;
    let askedSoftware = false;
    while (!this.stopped) {
      const stats = await this.stats().catch(() => null);
      if (stats) await this.keep('program', stats.program, '/whep', this.cfg.input.decoderDelay ?? 0, onReturn, () => (openedAt = Date.now()));
      if (stats?.pgm && onPgm) await this.keep('pgm', stats.pgm, '/whep/pgm', 0, onPgm);
      const ret = this.players.program.ret;
      if (ret && !askedSoftware && Date.now() - openedAt > 6000 && (await this.undecodable(ret))) {
        // Some hardware encoders make H.264 this browser receives but cannot
        // decode: switch Local commentary to its software encoder (once).
        askedSoftware = true;
        await this.call('POST', '/session/software-encoder').catch(() => undefined);
      }
      await sleep(ret ? 2000 : 1000);
    }
  }

  /** Opens a stream again when its SRT link has reconnected (or its WebRTC session broke). */
  private async keep(
    which: 'program' | 'pgm',
    proc: ProcessStats,
    path: string,
    bufferMs: number,
    onStream: (stream: MediaStream | null) => void,
    onOpened?: () => void,
  ): Promise<void> {
    const p = this.players[which];
    const state = p.ret?.pc.connectionState;
    const broken = !p.ret || state === 'failed' || state === 'closed' || proc.restarts !== p.restarts;
    if (!broken || proc.state !== 'running') return;
    await p.ret?.close();
    p.ret = undefined;
    onStream(null);
    p.restarts = proc.restarts;
    // The PGM is picture only (its ffmpeg already drops the sound; this keeps it that way).
    p.ret = await whepPlay({ url: `${HELPER_URL}${path}`, token: this.token, iceServers: [], bufferMs, videoOnly: which === 'pgm' }, onStream).catch(() => undefined);
    onOpened?.();
  }

  /** Video packets arrive but no frame has been decoded. */
  private async undecodable(ret: WebRtcSession): Promise<boolean> {
    let packets = 0;
    let frames = 0;
    (await ret.pc.getStats()).forEach((s) => {
      if (s.type === 'inbound-rtp' && s.kind === 'video') {
        packets = s.packetsReceived ?? 0;
        frames = s.framesDecoded ?? 0;
      }
    });
    return packets > 200 && frames === 0;
  }

  async stats(): Promise<HelperStats> {
    const res = await this.call('GET', '/session');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    this.lastStats = (await res.json()) as HelperStats;
    return this.lastStats;
  }

  get publishConnection(): RTCPeerConnection | undefined {
    return this.publish?.pc;
  }

  get publishConnection2(): RTCPeerConnection | undefined {
    return this.publish2?.pc;
  }

  async leave(): Promise<void> {
    this.stopped = true;
    await this.publish?.close();
    await this.publish2?.close();
    await this.players.program.ret?.close();
    await this.players.pgm.ret?.close();
    await this.call('DELETE', '/session').catch(() => undefined);
  }
}
