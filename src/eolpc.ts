// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * EOLPC guest-calling client. A commentator is an EOLPC "guest": the
 * producer declares a guest slot (a WHIP source assignment with a returnFeed)
 * and issues an invite. The invite token is the only credential the
 * commentator needs. All calls go through the commentary server at /ol.
 */
import { whepPlay, whipPublish, type WebRtcSession } from './whip-whep';

export type ReturnMode = 'program' | 'program-minus';

export interface GuestJoin {
  guestId: string;
  whipUrl?: string;
  returnOnly: boolean;
  feeds: { id: string; url: string; video?: boolean }[];
  defaultMode?: ReturnMode;
  returnMode?: ReturnMode;
  /** Undelayed commentator previews of sources (EOLPC v0.8.0+; empty or missing before). */
  previews?: Preview[];
}

export interface Preview {
  mixerInput: string;
  label: string;
  url: string;
}

/** The preview to watch: the one on the production's program input, else the only/first one. */
export function pickPreview(previews: Preview[] | undefined, input?: string | null): Preview | undefined {
  return previews?.find((p) => p.mixerInput === input) ?? previews?.[0];
}

const FALLBACK_ICE: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

/** Upstream URLs from EOLPC point at the backend; route them via our proxy. */
function viaProxy(url: string): string {
  const u = new URL(url, window.location.href);
  return u.pathname.startsWith('/api/v1/') ? `/ol${u.pathname}${u.search}` : url;
}

/** Accepts an EOLPC join URL (https://<backend>/guest/<inviteId>#<token>). */
export function parseJoinUrl(joinUrl: string): { inviteId: string; token: string } | null {
  try {
    const u = new URL(joinUrl);
    const m = u.pathname.match(/\/guest\/([\w-]+)\/?$/);
    const token = u.hash.replace(/^#/, '');
    return m && token ? { inviteId: m[1], token } : null;
  } catch {
    return null;
  }
}

export class EolpcGuest {
  private publish?: WebRtcSession;
  private ret?: WebRtcSession;
  private preview?: WebRtcSession;
  private iceServers: RTCIceServer[] = FALLBACK_ICE;
  join?: GuestJoin;
  /** The source preview being played, if any. */
  previewPlaying?: Preview;

  constructor(
    readonly inviteId: string,
    private readonly token: string,
    private readonly commentatorToken = '',
  ) {}

  private url(suffix: string): string {
    return `/ol/api/v1/guests/${encodeURIComponent(this.inviteId)}${suffix}`;
  }

  private async call(method: string, suffix: string, body?: unknown, keepalive = false): Promise<Response> {
    return fetch(this.url(suffix), {
      method,
      keepalive,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  /**
   * Joins, publishes the commentary and plays the return. With `preview`, also
   * plays the source's undelayed preview (video and the source's own sound),
   * when the production has one.
   */
  async connect(
    publishStream: MediaStream,
    onReturn: (stream: MediaStream) => void,
    preview?: { input?: string | null; onStream: (stream: MediaStream) => void },
  ): Promise<GuestJoin> {
    const ice = await fetch('/ol/api/v1/ice-servers', {
      headers: { 'x-commentator-token': this.commentatorToken },
    }).catch(() => null);
    if (ice?.ok) {
      const { iceServers } = await ice.json();
      if (Array.isArray(iceServers) && iceServers.length) this.iceServers = iceServers;
    }

    const res = await this.call('POST', '/join');
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(joinError(res.status, payload));
    this.join = payload as GuestJoin;

    if (this.join.whipUrl) {
      this.publish = await whipPublish(publishStream, {
        url: viaProxy(this.join.whipUrl),
        token: this.token,
        iceServers: this.iceServers,
      });
    }
    const feed = this.join.feeds?.[0];
    if (feed?.url) {
      // Non-fatal: the commentator is still on air without the return.
      this.ret = await whepPlay(
        { url: viaProxy(feed.url), token: this.token, iceServers: this.iceServers },
        onReturn,
      ).catch((err) => {
        console.warn('EOLPC return feed unavailable', err);
        return undefined;
      });
    }
    const p = preview ? pickPreview(this.join.previews, preview.input) : undefined;
    if (p && preview) {
      // Non-fatal too: the PGM is still there.
      this.preview = await whepPlay({ url: viaProxy(p.url), token: this.token, iceServers: this.iceServers }, preview.onStream).catch((err) => {
        console.warn('EOLPC source preview unavailable', err);
        return undefined;
      });
      if (this.preview) this.previewPlaying = p;
    }
    return this.join;
  }

  get previewConnection(): RTCPeerConnection | undefined {
    return this.preview?.pc;
  }

  get publishConnection(): RTCPeerConnection | undefined {
    return this.publish?.pc;
  }

  get returnConnection(): RTCPeerConnection | undefined {
    return this.ret?.pc;
  }

  /** Tells the operator in EOLPC Studio whether this commentator is muted. */
  async reportMute(muted: boolean): Promise<void> {
    await this.call('PUT', '/session/mute', { muted }).catch(() => undefined);
  }

  async setReturnMode(mode: ReturnMode): Promise<void> {
    const res = await this.call('PUT', '/session/return', { mode });
    if (!res.ok) throw new Error(`return mode change failed: HTTP ${res.status}`);
  }

  async leave(): Promise<void> {
    await this.call('DELETE', '/session', undefined, true).catch(() => undefined);
    await this.publish?.close();
    await this.ret?.close();
    await this.preview?.close();
    this.publish = this.ret = this.preview = undefined;
  }
}

function joinError(status: number, payload: { error?: string; message?: string }): string {
  const detail = payload.error ?? payload.message ?? '';
  switch (status) {
    case 401:
    case 403:
      return 'This commentary link is invalid or has expired. Ask the producer for a new one.';
    case 404:
      return 'Invite not found. Ask the producer for a new link.';
    case 409:
      return `The production is not live yet. ${detail}`.trim();
    default:
      return `Could not join EOLPC (HTTP ${status}). ${detail}`.trim();
  }
}
