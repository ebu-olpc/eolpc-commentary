// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Open Intercom (intercom-manager + Symphony Media Bridge) client.
 *
 * Signalling is inverted compared to WHIP: POST /session returns the SDP
 * *offer* built by the manager from the SMB endpoint, the browser answers with
 * PATCH /session/:id. SMB does not mix; it forwards each active speaker on its
 * own SSRC and never sends you your own voice, so mix-minus happens client side.
 *
 * Every line is a party line: everyone with a session on it hears it. To talk
 * to one person, talk on their line. A commentator has a session only on the
 * lines they joined (TALK) or listen to (LISTEN); a listen-only session shows
 * up as "<name> (listening)".
 *
 * All calls go through the commentary server at /ic (which adds the OSC SAT).
 */

export interface Participant {
  name: string;
  sessionId: string;
  endpointId: string;
  isActive: boolean;
  isWhip: boolean;
}

export interface LineInfo {
  name: string;
  id: string;
  programOutputLine?: boolean;
  participants: Participant[];
}

export interface ProductionInfo {
  name: string;
  productionId: string;
  lines: LineInfo[];
}

/** Username suffix for listen-only sessions. */
export const LISTENING_SUFFIX = ' (listening)';

const API = '/ic/api/v1';
// The manager rate-limits /session and /heartbeat at 10/min per client IP, and
// every session reaches it through this server's IP. Sessions turn inactive
// after 60 s without a heartbeat, so 40 s (with jitter) leaves room for ~6
// sessions; joining only the lines in use keeps well inside that.
const HEARTBEAT_MS = 40_000;
const ICE_TIMEOUT_MS = 5_000;

let commentatorToken = '';

/** The commentator link's token; the server only lets it reach that link's production. */
export function setCommentatorToken(token: string): void {
  commentatorToken = token;
}

const authHeaders = (): Record<string, string> =>
  commentatorToken ? { 'x-commentator-token': commentatorToken } : {};

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { ...authHeaders(), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`intercom ${method} ${path}: HTTP ${res.status} ${await res.text()}`);
  const text = await res.text();
  return (text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text) as T;
}

export function getProduction(productionId: string): Promise<ProductionInfo> {
  return api<ProductionInfo>('GET', `/production/${productionId}`);
}

export interface IntercomEvents {
  onTrack(track: MediaStreamTrack): void;
  onDominantSpeaker(endpointId: string | null): void;
  onState(state: RTCPeerConnectionState): void;
  onLost(): void;
}

/** One session on one line. */
export class IntercomSession {
  private pc?: RTCPeerConnection;
  sessionId?: string;
  private heartbeat?: number;

  constructor(
    readonly productionId: string,
    readonly lineId: string,
    readonly username: string,
    private readonly events: IntercomEvents,
  ) {}

  async join(sendTrack: MediaStreamTrack): Promise<void> {
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }],
    });
    this.pc = pc;

    // Added before the remote offer so it binds to the first audio m-line,
    // which is the only SSRC the manager reads from the answer.
    pc.addTrack(sendTrack, new MediaStream([sendTrack]));
    pc.ontrack = (ev) => this.events.onTrack(ev.track);
    pc.onconnectionstatechange = () => this.events.onState(pc.connectionState);

    const dc = pc.createDataChannel('conference-data-channel', { ordered: true });
    dc.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === 'DominantSpeaker') this.events.onDominantSpeaker(msg.endpoint ?? null);
      } catch {
        /* not JSON */
      }
    };

    const { sessionId, sdp } = await api<{ sessionId: string; sdp: string }>('POST', '/session', {
      productionId: this.productionId,
      lineId: this.lineId,
      username: this.username,
    });
    this.sessionId = sessionId;

    await pc.setRemoteDescription({ type: 'offer', sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    await waitForIce(pc, ICE_TIMEOUT_MS);
    await api('PATCH', `/session/${sessionId}`, { sdpAnswer: pc.localDescription?.sdp });

    // Spread heartbeats of several sessions so they do not hit the limit together.
    const jitter = Math.random() * 5_000;
    this.heartbeat = window.setInterval(() => void this.beat(), HEARTBEAT_MS - jitter);
  }

  private async beat(): Promise<void> {
    if (!this.sessionId) return;
    const res = await fetch(`${API}/heartbeat/${this.sessionId}`, { headers: authHeaders() }).catch(() => null);
    if (res?.status === 410) {
      window.clearInterval(this.heartbeat);
      this.events.onLost();
    }
  }

  /** The line's peer connection, for the producer's connection health. */
  get connection(): RTCPeerConnection | undefined {
    return this.pc;
  }

  /** Connection state and audio packet counts, for the page's connection details. */
  async stats(): Promise<{ state: string; packetsIn: number; streamsIn: number; packetsOut: number }> {
    const out = { state: this.pc?.connectionState ?? 'closed', packetsIn: 0, streamsIn: 0, packetsOut: 0 };
    (await this.pc?.getStats())?.forEach((s) => {
      if (s.type === 'inbound-rtp' && s.kind === 'audio') {
        out.packetsIn += s.packetsReceived ?? 0;
        out.streamsIn += 1;
      }
      if (s.type === 'outbound-rtp' && s.kind === 'audio') out.packetsOut += s.packetsSent ?? 0;
    });
    return out;
  }

  async leave(): Promise<void> {
    window.clearInterval(this.heartbeat);
    this.pc?.close();
    if (this.sessionId) {
      await fetch(`${API}/session/${this.sessionId}`, { method: 'DELETE', keepalive: true, headers: authHeaders() }).catch(
        () => undefined,
      );
    }
    this.pc = undefined;
    this.sessionId = undefined;
  }
}

function waitForIce(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(resolve, timeoutMs);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(t);
        resolve();
      }
    });
  });
}

// ---- Producer helpers ------------------------------------------------------

export interface IntercomProduction {
  name: string;
  productionId: string;
  lines?: LineInfo[];
}

/** `headers` carry the producer key, if any; a signed-in producer's cookie goes along by itself. */
export async function listIntercomProductions(headers: Record<string, string>): Promise<IntercomProduction[]> {
  const res = await fetch(`${API}/productionlist?limit=100&offset=0&extended=true`, { headers });
  if (!res.ok) throw new Error(`intercom productions: HTTP ${res.status}`);
  return (await res.json()).productions ?? [];
}

export async function createIntercomProduction(
  headers: Record<string, string>,
  name: string,
  lines: string[],
): Promise<IntercomProduction> {
  const res = await fetch(`${API}/production`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ name, lines: lines.map((l) => ({ name: l, programOutputLine: false })) }),
  });
  if (!res.ok) throw new Error(`create intercom production: HTTP ${res.status} ${await res.text()}`);
  return res.json();
}
