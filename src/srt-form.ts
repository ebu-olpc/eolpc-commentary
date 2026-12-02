// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { h } from './util';

/**
 * SRT settings as on vMix's SRT dialog. The common fields are always shown;
 * passphrase, key length, decoder delay and audio track sit under "Advanced
 * options", which opens by itself when one of them is set.
 */

export type SrtMode = 'caller' | 'listener' | 'rendezvous';

export interface SrtEndpoint {
  mode: SrtMode;
  host: string;
  port: number;
  latency: number;
  streamId: string;
  passphrase: string;
  keyLength: 0 | 16 | 24 | 32;
  /** Incoming only: extra buffer (ms) on the commentator's picture and sound. */
  decoderDelay?: number;
  /** Incoming: the audio track to hear. Outgoing: the track carrying the commentary. */
  audioTrack: number;
}

export interface SrtSettings {
  /** The incoming stream the commentators watch and hear. */
  input: SrtEndpoint;
  /** Optional: the production's PGM, shown as picture-in-picture (not heard). */
  pgm?: SrtEndpoint | null;
  outputs: SrtEndpoint[];
  preview: '720p' | '1080p' | 'passthrough';
  video: 'none' | 'webcam';
  /** Also offer each commentator's commentary as WebRTC on their local network. */
  lanWebrtc?: boolean;
}

export const DEFAULT_LATENCY = 200;

export const emptyEndpoint = (incoming = false): SrtEndpoint => ({
  mode: 'caller',
  host: '',
  port: 0,
  latency: DEFAULT_LATENCY,
  streamId: '',
  passphrase: '',
  keyLength: 0,
  ...(incoming ? { decoderDelay: 0 } : {}),
  audioTrack: 1,
});

/** "caller 10.0.0.5:9000" for summaries. */
export const describeEndpoint = (e: SrtEndpoint) =>
  `${e.mode} ${e.mode === 'listener' ? `${e.host || 'any address'}:${e.port}` : `${e.host}:${e.port}`}${e.streamId ? ` · ${e.streamId}` : ''}`;

const MODES: [SrtMode, string][] = [
  ['caller', 'SRT (Caller)'],
  ['listener', 'SRT (Listener)'],
  ['rendezvous', 'SRT (Rendezvous)'],
];

const KEY_LENGTHS: [number, string][] = [
  [0, 'Auto'],
  [16, '16 (AES-128)'],
  [24, '24 (AES-192)'],
  [32, '32 (AES-256)'],
];

/** noAudio: a picture only (the PGM), so no audio track to pick. */
export function srtFields(value: SrtEndpoint, opts: { incoming: boolean; title: string; hint?: string; noAudio?: boolean }) {
  const mode = h('select', {}, ...MODES.map(([v, label]) => h('option', { value: v, selected: value.mode === v }, label)));
  const host = h('input', { type: 'text', value: value.host, autocomplete: 'off', spellcheck: 'false' });
  const hostLabel = h('span');
  const port = h('input', { type: 'number', min: '1', max: '65535', value: value.port ? String(value.port) : '', required: true, class: 'port' });
  const latency = h('input', { type: 'number', min: '20', max: '8000', value: String(value.latency || DEFAULT_LATENCY), class: 'ms' });
  const streamId = h('input', { type: 'text', value: value.streamId, autocomplete: 'off', spellcheck: 'false', placeholder: 'optional' });
  const passphrase = h('input', { type: 'text', value: value.passphrase, autocomplete: 'off', spellcheck: 'false', placeholder: 'none', minlength: '10', maxlength: '79' });
  const keyLength = h('select', {}, ...KEY_LENGTHS.map(([v, label]) => h('option', { value: String(v), selected: value.keyLength === v }, label)));
  const decoderDelay = h('input', { type: 'number', min: '0', max: '4000', value: String(value.decoderDelay ?? 0), class: 'ms' });
  const audioTrack = h('input', { type: 'number', min: '1', max: '8', value: String(value.audioTrack || 1), class: 'track' });

  const syncMode = () => {
    const listener = mode.value === 'listener';
    host.required = !listener;
    host.placeholder = listener ? 'any (optional)' : 'e.g. 10.0.0.5';
    hostLabel.textContent = listener ? 'Listen on (address)' : 'Hostname';
  };
  mode.addEventListener('change', syncMode);
  syncMode();

  const advancedSet =
    !!value.passphrase || !!value.keyLength || !!value.decoderDelay || (value.audioTrack ?? 1) !== 1;
  const advanced = h(
    'details',
    { class: 'srt-advanced', open: advancedSet },
    h('summary', {}, 'Advanced options'),
    h(
      'div',
      { class: 'srt-grid' },
      h('label', {}, 'Passphrase', passphrase),
      h('label', {}, 'Key Length', keyLength),
      opts.incoming ? h('label', {}, 'Decoder delay (ms)', decoderDelay) : null,
      opts.noAudio ? null : h('label', {}, opts.incoming ? 'Audio track to hear' : 'Audio track (commentary)', audioTrack),
    ),
  );

  const el = h(
    'fieldset',
    { class: 'srt' },
    h('legend', {}, opts.title),
    opts.hint ? h('p', { class: 'muted keys' }, opts.hint) : null,
    h(
      'div',
      { class: 'srt-grid main' },
      h('label', {}, 'Type', mode),
      h('label', { class: 'host' }, hostLabel, host),
      h('label', {}, 'Port', port),
      h('label', {}, 'Latency (ms)', latency),
      h('label', { class: 'streamid' }, 'StreamID', streamId),
    ),
    advanced,
  );

  const read = (): SrtEndpoint => ({
    mode: mode.value as SrtMode,
    host: host.value.trim(),
    port: Number(port.value),
    latency: Number(latency.value) || DEFAULT_LATENCY,
    streamId: streamId.value.trim(),
    passphrase: passphrase.value,
    keyLength: Number(keyLength.value) as SrtEndpoint['keyLength'],
    ...(opts.incoming ? { decoderDelay: Number(decoderDelay.value) || 0 } : {}),
    audioTrack: Number(audioTrack.value) || 1,
  });

  return { el, read };
}
