// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Minimal WHIP (RFC 9725) / WHEP client. One HTTP POST with the SDP offer,
 * the answer comes back in the body, the session URL in the Location header.
 */

export interface SessionOptions {
  url: string;
  token?: string;
  iceServers?: RTCIceServer[];
  /** WHEP: playout buffer in ms (0 = as little as possible). Delays picture and sound together. */
  bufferMs?: number;
  /** Ask for mono Opus (default). MediaMTX refuses Opus with stereo=0 and takes G.722 instead. */
  monoHint?: boolean;
  /** WHEP: ask for the picture only (the PGM in the picture-in-picture must never be heard). */
  videoOnly?: boolean;
}

export interface WebRtcSession {
  pc: RTCPeerConnection;
  close(): Promise<void>;
}

/** The WHIP/WHEP server answered with an error status. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const ICE_GATHER_TIMEOUT_MS = 2000;

function waitForIce(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => pc.iceGatheringState === 'complete' && done();
    pc.addEventListener('icegatheringstatechange', check);
    // Non-trickle: send whatever candidates we have after a short wait.
    setTimeout(done, ICE_GATHER_TIMEOUT_MS);
  });
}

/** Prefer Opus at full band, mono, no DTX — commentary must never gate. */
function tuneOpus(sdp: string, monoHint = true): string {
  const m = sdp.match(/a=rtpmap:(\d+) opus\/48000/i);
  if (!m) return sdp;
  const pt = m[1];
  const params = `minptime=10;useinbandfec=1;${monoHint ? 'stereo=0;' : ''}usedtx=0;maxaveragebitrate=128000`;
  const fmtp = new RegExp(`a=fmtp:${pt} [^\\r\\n]*`);
  return fmtp.test(sdp)
    ? sdp.replace(fmtp, `a=fmtp:${pt} ${params}`)
    : sdp.replace(m[0], `${m[0]}\r\na=fmtp:${pt} ${params}`);
}

async function negotiate(pc: RTCPeerConnection, opts: SessionOptions): Promise<string | null> {
  const offer = await pc.createOffer();
  await pc.setLocalDescription({ type: 'offer', sdp: tuneOpus(offer.sdp ?? '', opts.monoHint) });
  await waitForIce(pc);

  const headers: Record<string, string> = { 'content-type': 'application/sdp' };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;

  const res = await fetch(opts.url, {
    method: 'POST',
    headers,
    body: pc.localDescription?.sdp ?? '',
  });
  if (!res.ok) throw new HttpError(res.status, `${opts.url} → HTTP ${res.status} ${await res.text()}`);

  const answer = await res.text();
  await pc.setRemoteDescription({ type: 'answer', sdp: answer });
  const location = res.headers.get('location');
  return location ? new URL(location, new URL(opts.url, window.location.href)).toString() : null;
}

function closer(pc: RTCPeerConnection, resource: string | null, token?: string) {
  return async () => {
    pc.close();
    if (!resource) return;
    await fetch(resource, {
      method: 'DELETE',
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }).catch(() => undefined);
  };
}

/** Publish a MediaStream (commentary audio, optional camera) to a WHIP endpoint. */
export async function whipPublish(stream: MediaStream, opts: SessionOptions): Promise<WebRtcSession> {
  const pc = new RTCPeerConnection({ iceServers: opts.iceServers, bundlePolicy: 'max-bundle' });
  for (const track of stream.getTracks()) {
    pc.addTransceiver(track, { direction: 'sendonly', streams: [stream] });
  }
  const resource = await negotiate(pc, opts);
  return { pc, close: closer(pc, resource, opts.token) };
}

/** Play an egress via WHEP; resolves once the remote stream has its first track. */
export async function whepPlay(
  opts: SessionOptions,
  onStream: (stream: MediaStream) => void,
): Promise<WebRtcSession> {
  const pc = new RTCPeerConnection({ iceServers: opts.iceServers, bundlePolicy: 'max-bundle' });
  pc.addTransceiver('video', { direction: 'recvonly' });
  // No audio m-line at all for video-only: the server then has no way to send sound.
  if (!opts.videoOnly) pc.addTransceiver('audio', { direction: 'recvonly' });

  const stream = new MediaStream();
  pc.ontrack = (ev) => {
    // Keep jitter buffers minimal for the program return (or as long as asked: up to 4 s).
    const r = ev.receiver as RTCRtpReceiver & { jitterBufferTarget?: number | null };
    if ('jitterBufferTarget' in r) r.jitterBufferTarget = Math.min(4000, Math.max(0, opts.bufferMs ?? 0));
    stream.addTrack(ev.track);
    onStream(stream);
  };

  const resource = await negotiate(pc, opts);
  return { pc, close: closer(pc, resource, opts.token) };
}
