// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * WebRTC gateway: a remote server (e.g. a SMPTE 2110 ⇄ WebRTC gateway) that
 * offers the incoming stream (and optionally the PGM) over WHEP and takes each
 * position's commentary over WHIP. This page connects to it directly; nothing
 * runs on the commentator's computer. The contract is docs/WEBRTC-GATEWAY.md.
 *
 * Every leg reconnects by itself: a gateway restart or a network drop costs a
 * few seconds, not a rejoin. A new WHIP publish replaces the old session at
 * the gateway (contract §4), so no DELETE has to reach it first.
 */
import { HttpError, whepPlay, whipPublish, type WebRtcSession } from './whip-whep';

export interface GatewayEndpoint {
  url: string;
  token: string;
}

/** This position's gateway settings, from the commentary server. */
export interface WebrtcConfig {
  production: string;
  /** The incoming stream the commentator watches and hears (WHEP). */
  input: GatewayEndpoint;
  /** The production's PGM, shown small and silent over the incoming stream (WHEP). */
  pgm: GatewayEndpoint | null;
  /** Where this position's commentary goes (WHIP). */
  output: GatewayEndpoint;
  video: 'none' | 'webcam';
  /** Extra playout buffer (ms) on the incoming stream. */
  decoderDelay: number;
  iceServers: RTCIceServer[];
}

export function fetchWebrtcConfig(commentatorToken: string): Promise<WebrtcConfig> {
  return fetch('/commentator-api/webrtc', { headers: { 'x-commentator-token': commentatorToken } }).then(async (res) => {
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    return body as WebrtcConfig;
  });
}

export type LegName = 'program' | 'pgm' | 'commentary';
export type LegState = 'connecting' | 'running' | 'reconnecting';

export interface LegStatus {
  state: LegState;
  error: string | null;
  reconnects: number;
}

/** "gw.example.com" for summaries. */
export const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** A readable reason: the browser only says "Failed to fetch" for network, certificate and CORS failures alike. */
function reason(err: unknown, url: string): string {
  if (err instanceof HttpError) {
    if (err.status === 401 || err.status === 403) return `${hostOf(url)} refused the token (HTTP ${err.status})`;
    if (err.status === 404) return `${hostOf(url)} does not know this address (HTTP 404)`;
    if (err.status === 503) return `${hostOf(url)} has no signal for it yet (HTTP 503)`;
    return err.message;
  }
  if (err instanceof TypeError) return `could not reach ${hostOf(url)} (network, certificate or CORS)`;
  return (err as Error)?.message ?? String(err);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Waits between attempts: 1 s, 2 s, 4 s … up to 10 s. */
const backoff = (attempt: number) => Math.min(10_000, 1000 * 2 ** Math.min(attempt, 4));
/** A connection that stays "disconnected" this long is opened again. */
const DISCONNECTED_MS = 5000;

interface Leg {
  session?: WebRtcSession;
  status: LegStatus;
  attempts: number;
  nextTry: number;
  disconnectedSince: number;
  /** Has its first picture or sound (players). */
  receiving: boolean;
}

export class GatewayCommentary {
  private legs: Record<LegName, Leg>;
  private stopped = false;
  /** The PGM is played (for the picture-in-picture). */
  readonly hasPgm: boolean;
  /** Plays the incoming stream (and the PGM); off for the second commentator at a desk for two. */
  readonly plays: boolean;

  constructor(
    private readonly cfg: WebrtcConfig,
    opts: { commentaryOnly?: boolean } = {},
  ) {
    const leg = (): Leg => ({ status: { state: 'connecting', error: null, reconnects: 0 }, attempts: 0, nextTry: 0, disconnectedSince: 0, receiving: false });
    this.legs = { program: leg(), pgm: leg(), commentary: leg() };
    this.plays = !opts.commentaryOnly;
    this.hasPgm = this.plays && !!cfg.pgm;
  }

  /**
   * Publishes the commentary and plays the incoming stream (and the PGM). A
   * refused first publish (wrong token or address) is thrown, so the setup
   * screen shows it; anything else is retried in the background.
   */
  async connect(
    publishStream: MediaStream,
    onReturn: (stream: MediaStream | null) => void,
    onPgm?: (stream: MediaStream | null) => void,
  ): Promise<void> {
    try {
      await this.publish(publishStream);
    } catch (err) {
      if (err instanceof HttpError && [401, 403, 404].includes(err.status)) throw new Error(`Commentary (WHIP): ${reason(err, this.cfg.output.url)}`);
    }
    void this.keep(publishStream, onReturn, this.hasPgm ? onPgm : undefined);
  }

  status(name: LegName): LegStatus {
    return this.legs[name].status;
  }

  get publishConnection(): RTCPeerConnection | undefined {
    return this.legs.commentary.session?.pc;
  }

  /** A leg's peer connection (none while it is reconnecting), for the producer's connection health. */
  connection(name: LegName): RTCPeerConnection | undefined {
    return this.legs[name].session?.pc;
  }

  /** Called whenever the commentary is published again (the camera sender is a new one). */
  onRepublish: (pc: RTCPeerConnection) => void = () => {};

  private async publish(stream: MediaStream): Promise<void> {
    const leg = this.legs.commentary;
    try {
      leg.session = await whipPublish(stream, { url: this.cfg.output.url, token: this.cfg.output.token || undefined, iceServers: this.cfg.iceServers });
      leg.attempts = 0;
      leg.status.error = null;
      this.onRepublish(leg.session.pc);
    } catch (err) {
      this.failed(leg, reason(err, this.cfg.output.url));
      throw err;
    }
  }

  private async play(name: 'program' | 'pgm', ep: GatewayEndpoint, bufferMs: number, onStream: (stream: MediaStream | null) => void): Promise<void> {
    const leg = this.legs[name];
    leg.receiving = false;
    try {
      // The PGM is picture only: never any sound on it to confuse the commentator.
      leg.session = await whepPlay({ url: ep.url, token: ep.token || undefined, iceServers: this.cfg.iceServers, bufferMs, videoOnly: name === 'pgm' }, (stream) => {
        leg.receiving = true;
        onStream(stream);
      });
      leg.attempts = 0;
      leg.status.error = null;
    } catch (err) {
      this.failed(leg, reason(err, ep.url));
    }
  }

  private failed(leg: Leg, error: string): void {
    leg.session = undefined;
    leg.status.error = error;
    leg.nextTry = Date.now() + backoff(leg.attempts++);
  }

  /** Is this leg's session gone, failed, or disconnected for too long? */
  private broken(leg: Leg): boolean {
    const st = leg.session?.pc.connectionState;
    if (!leg.session || st === 'failed' || st === 'closed') return true;
    if (st === 'disconnected') {
      leg.disconnectedSince ||= Date.now();
      return Date.now() - leg.disconnectedSince > DISCONNECTED_MS;
    }
    leg.disconnectedSince = 0;
    return false;
  }

  private async keep(
    publishStream: MediaStream,
    onReturn: (stream: MediaStream | null) => void,
    onPgm?: (stream: MediaStream | null) => void,
  ): Promise<void> {
    const players: [LegName, GatewayEndpoint, number, (s: MediaStream | null) => void][] = !this.plays
      ? []
      : [
          ['program', this.cfg.input, this.cfg.decoderDelay, onReturn],
          ...(onPgm && this.cfg.pgm ? [['pgm', this.cfg.pgm, 0, onPgm] as [LegName, GatewayEndpoint, number, (s: MediaStream | null) => void]] : []),
        ];
    while (!this.stopped) {
      for (const [name, ep, bufferMs, onStream] of [...players, ['commentary', this.cfg.output, 0, () => {}] as const]) {
        if (this.stopped) break;
        const leg = this.legs[name];
        if (!this.broken(leg)) {
          const st = leg.session!.pc.connectionState;
          leg.status.state = st === 'connected' && (name === 'commentary' || leg.receiving) ? 'running' : leg.status.state;
          continue;
        }
        if (Date.now() < leg.nextTry) continue;
        // Was running (or tried): this is a reconnect.
        if (leg.session || leg.status.state !== 'connecting' || leg.attempts) {
          leg.status.state = 'reconnecting';
          leg.status.reconnects += leg.session ? 1 : 0;
        }
        const old = leg.session;
        leg.session = undefined;
        leg.disconnectedSince = 0;
        await old?.close();
        if (name === 'commentary') await this.publish(publishStream).catch(() => undefined);
        else {
          onStream(null);
          await this.play(name, ep, bufferMs, onStream);
        }
      }
      await sleep(1000);
    }
  }

  async leave(): Promise<void> {
    this.stopped = true;
    await Promise.all(Object.values(this.legs).map((leg) => leg.session?.close()));
  }
}
