// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Production presets: the shows prepared in advance on the producer page.
 *
 * A preset holds what the operator sets:
 *   name, positions, linePrefix, commentators   commentator positions and intercom lines
 *   startsAt                                    broadcast start (ISO time)
 *   endsAt                                      broadcast end (ISO time) or null: stopped automatically then
 *   prepareHours                                create the EOLPC + intercom productions this long before
 *   autoActivate, activateMinutes               activate the EOLPC production this long before (opt-in)
 *   transport                                   'openlive' (default), 'srt' or 'webrtc'
 *   sourcePreview                               'openlive': the watched input gets an undelayed commentator
 *                                               preview (default on; EOLPC v0.8.0+)
 *   content: { sources, clips, graphics, pips } EOLPC source / clip / graphic ids, number of PiPs ('openlive',
 *                                               new EOLPC production only)
 *   openLive: { productionId, programInput,     use an existing EOLPC production instead of creating one
 *               slots }                         (productionId null = create): the input the commentators watch,
 *                                               and per position an existing guest slot or 'new' (one is added)
 *   intercom: { productionId, lines }           use an existing intercom production (null = create): per position
 *                                               an existing line id, or 'new' ("<linePrefix><i>" is added)
 *   srt: { input, pgm, outputs, preview, video, local SRT ('srt'): the incoming stream the commentators watch,
 *          lanWebrtc }                          optionally the PGM (picture-in-picture), one commentary out per
 *                                               position (vMix's fields, see validateSrtEndpoint), the
 *                                               preview picture, whether commentary carries video, and
 *                                               whether it is also offered as WebRTC on the commentator's LAN;
 *                                               Local commentary on each commentator's computer does the work
 *   webrtc: { input, pgm, outputs, video,       WebRTC gateway ('webrtc', docs/WEBRTC-GATEWAY.md): WHEP for the
 *             decoderDelay, turn }              incoming stream (and optional PGM), one WHIP per position for the
 *                                               commentary, each {url, token}; the pages connect to it directly
 * and what the server records (never sent by the page):
 *   status        'draft' | 'prepared' | 'error'
 *   prepared      bootstrap() result: production ids, positions, warnings, what was created
 *   owned         { openLive, intercom, added }: ids of the productions this preset created, and
 *                 (added: { slots, lines, previews }) the guest slots, lines and preview flags it added to productions it
 *                 did not create, each saved the moment it was made; only these are ever
 *                 deleted with the preset
 *   error, lastAttemptAt
 *   activatedAt, activateError, lastActivateAttempt
 *   stoppedAt, stopError, lastStopAttempt        stopped by hand or at endsAt; cleared by a new start
 *
 * Backends:
 *   CouchDB     PRODUCTIONS_DB_URL (+ _USER, _PASSWORD, _NAME): one document per
 *               preset, shared by every machine that points at the database.
 *               The last list read is cached in .productions-cache.json, so a
 *               show can still be worked on when the database cannot be reached;
 *               editing needs the database.
 *   local file  productions.json next to .env, when no database is configured.
 *
 * Both backends keep a revision per preset: saving over a newer revision fails
 * with a conflict instead of silently overwriting someone else's edit.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const NAME_RE = /^[A-Za-z0-9_]{1,40}$/;
const PREFIX_RE = /^[A-Za-z0-9_-]{1,30}$/;
const ID_RE = /^[\w-]{1,100}$/;
export const MAX_POSITIONS = 4;
export const MAX_INPUTS = 16;
export const MAX_GRAPHICS = 4;
export const MAX_PIPS = 4;

const SERVER_FIELDS = [
  'status', 'prepared', 'owned', 'error', 'lastAttemptAt',
  'activatedAt', 'activateError', 'lastActivateAttempt',
  'stoppedAt', 'stopError', 'lastStopAttempt',
];
export const MAX_DURATION_HOURS = 7 * 24;

export class StoreError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const idList = (value, what, max) => {
  const list = [...new Set((Array.isArray(value) ? value : []).map(String).filter(Boolean))];
  if (list.length > max) throw new StoreError(400, `${what}: at most ${max}`);
  if (list.some((id) => !ID_RE.test(id))) throw new StoreError(400, `${what}: invalid id`);
  return list;
};

export const SRT_MODES = ['caller', 'listener', 'rendezvous'];
export const SRT_KEY_LENGTHS = [0, 16, 24, 32];
export const SRT_PREVIEWS = ['720p', '1080p', 'passthrough'];
const HOST_RE = /^[A-Za-z0-9.-]{1,253}$|^\[?[0-9A-Fa-f:.]{2,45}\]?$/;

const intIn = (value, fallback, min, max, what) => {
  const n = value === undefined || value === '' || value === null ? fallback : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new StoreError(400, `${what}: ${min}–${max}`);
  return n;
};

/**
 * One SRT connection, with the fields of vMix's SRT dialog:
 *   mode         caller | listener | rendezvous
 *   host         where to connect (caller, rendezvous); local address to listen on (listener, optional)
 *   port, latency (ms, default 200), streamId
 *   passphrase   empty, or 10–79 characters; keyLength 0 (auto) | 16 | 24 | 32 bytes
 *   decoderDelay ms of extra buffer on the commentator's picture and sound (incoming only)
 *   audioTrack   incoming: the track to hear; outgoing: the track carrying the commentary
 */
export function validateSrtEndpoint(e, what, { incoming = false } = {}) {
  const mode = String(e?.mode ?? 'caller');
  if (!SRT_MODES.includes(mode)) throw new StoreError(400, `${what}: type must be caller, listener or rendezvous`);
  const host = String(e?.host ?? '').trim();
  if (mode !== 'listener' && !host) throw new StoreError(400, `${what}: hostname is required`);
  if (host && !HOST_RE.test(host)) throw new StoreError(400, `${what}: hostname is not valid`);
  const port = intIn(e?.port, NaN, 1, 65535, `${what}: port`);
  const latency = intIn(e?.latency, 200, 20, 8000, `${what}: latency (ms)`);
  const streamId = String(e?.streamId ?? '').trim();
  if (streamId.length > 512 || /[\u0000-\u001f]/.test(streamId)) throw new StoreError(400, `${what}: StreamID is too long`);
  const passphrase = String(e?.passphrase ?? '');
  if (passphrase && (passphrase.length < 10 || passphrase.length > 79)) {
    throw new StoreError(400, `${what}: passphrase must be 10–79 characters (or empty)`);
  }
  const keyLength = Number(e?.keyLength ?? 0);
  if (!SRT_KEY_LENGTHS.includes(keyLength)) throw new StoreError(400, `${what}: key length must be auto, 16, 24 or 32`);
  return {
    mode,
    host,
    port,
    latency,
    streamId,
    passphrase,
    keyLength,
    ...(incoming ? { decoderDelay: intIn(e?.decoderDelay, 0, 0, 4000, `${what}: decoder delay (ms)`) } : {}),
    audioTrack: intIn(e?.audioTrack, 1, 1, 8, `${what}: audio track`),
  };
}

function validateSrt(srt, positions) {
  const outputs = Array.isArray(srt?.outputs) ? srt.outputs : [];
  if (outputs.length < positions) throw new StoreError(400, 'Local SRT: fill in the outgoing commentary for every position');
  const preview = String(srt?.preview ?? '720p');
  if (!SRT_PREVIEWS.includes(preview)) throw new StoreError(400, 'Local SRT: preview must be 720p, 1080p or passthrough');
  return {
    input: validateSrtEndpoint(srt?.input, 'Incoming stream', { incoming: true }),
    // Optional: the production's PGM, shown small over the incoming stream (picture-in-picture, no sound).
    pgm: srt?.pgm ? validateSrtEndpoint(srt.pgm, 'PGM') : null,
    outputs: outputs.slice(0, positions).map((o, i) => validateSrtEndpoint(o, `Commentary out ${i + 1}`)),
    preview,
    video: srt?.video === 'webcam' ? 'webcam' : 'none',
    // Also offer each commentator's commentary as WebRTC on their own local network.
    lanWebrtc: srt?.lanWebrtc === true,
  };
}

export const TRANSPORTS = ['openlive', 'srt', 'webrtc'];

const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])$/;

/**
 * One WHIP or WHEP endpoint of a WebRTC gateway (docs/WEBRTC-GATEWAY.md):
 *   url     https:// (http:// only on this computer, for testing)
 *   token   bearer token, optional
 */
export function validateWebrtcEndpoint(e, what) {
  const raw = String(e?.url ?? '').trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new StoreError(400, `${what}: enter the full address, https://…`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOST_RE.test(url.hostname))) {
    throw new StoreError(400, `${what}: the address must start with https:// (browsers refuse plain http from an https page)`);
  }
  if (url.username || url.password) throw new StoreError(400, `${what}: put the credentials in the token, not in the address`);
  if (url.hash) throw new StoreError(400, `${what}: the address cannot have a #fragment`);
  const token = String(e?.token ?? '').trim();
  if (token.length > 1024 || /[^\x21-\x7e]/.test(token)) throw new StoreError(400, `${what}: the token can only have visible characters, up to 1024`);
  return { url: url.href, token };
}

function validateTurn(t) {
  const urls = String(t?.urls ?? '').trim();
  if (!urls) return null;
  if (!/^turns?:[\w.:[\]-]+(\?transport=(udp|tcp))?$/.test(urls)) {
    throw new StoreError(400, 'TURN server: turn:host:port or turns:host:port (optionally ?transport=tcp)');
  }
  const username = String(t?.username ?? '').slice(0, 256);
  const credential = String(t?.credential ?? '').slice(0, 256);
  return { urls, username, credential };
}

function validateWebrtc(w, positions) {
  const outputs = Array.isArray(w?.outputs) ? w.outputs : [];
  if (outputs.length < positions) throw new StoreError(400, 'WebRTC: fill in the commentary WHIP address for every position');
  const out = outputs.slice(0, positions).map((o, i) => validateWebrtcEndpoint(o, `Commentary out ${i + 1} (WHIP)`));
  if (new Set(out.map((o) => o.url)).size !== out.length) throw new StoreError(400, 'WebRTC: each position needs a WHIP address of its own');
  return {
    input: validateWebrtcEndpoint(w?.input, 'Incoming stream (WHEP)'),
    pgm: w?.pgm?.url ? validateWebrtcEndpoint(w.pgm, 'PGM (WHEP)') : null,
    outputs: out,
    video: w?.video === 'webcam' ? 'webcam' : 'none',
    decoderDelay: intIn(w?.decoderDelay, 0, 0, 4000, 'Decoder delay (ms)'),
    turn: validateTurn(w?.turn),
  };
}

const INPUT_RE = /^video_in_\d{1,2}$/;
const UPSTREAM_ID_RE = /^[\w-]{1,100}$/;

/** An existing intercom production to use, with a line (id or 'new') per position; null = create one. */
function validateIntercomChoice(ic, positions) {
  if (!ic?.productionId) return { productionId: null, lines: [] };
  const productionId = String(ic.productionId);
  if (!/^\d{1,12}$/.test(productionId)) throw new StoreError(400, 'Intercom production: invalid id');
  const lines = Array.from({ length: positions }, (_, i) => String(ic.lines?.[i] ?? 'new'));
  if (lines.some((l) => l !== 'new' && !/^\d{1,12}$/.test(l))) throw new StoreError(400, 'Intercom line: invalid id');
  return { productionId, lines };
}

/** An existing EOLPC production to use, with the program input and a guest slot (or 'new') per position. */
function validateEolpcChoice(ol, positions) {
  if (!ol?.productionId) return null;
  const productionId = String(ol.productionId);
  if (!UPSTREAM_ID_RE.test(productionId)) throw new StoreError(400, 'EOLPC production: invalid id');
  const programInput = String(ol.programInput ?? '');
  if (!INPUT_RE.test(programInput)) throw new StoreError(400, 'Pick the input the commentators watch');
  const slots = Array.from({ length: positions }, (_, i) => String(ol.slots?.[i] ?? 'new'));
  if (slots.some((s) => s !== 'new' && !INPUT_RE.test(s))) throw new StoreError(400, 'Guest slot: invalid input');
  const picked = slots.filter((s) => s !== 'new');
  if (new Set(picked).size !== picked.length) throw new StoreError(400, 'Each commentator needs a guest slot of their own');
  if (picked.includes(programInput)) throw new StoreError(400, 'The program input cannot also be a guest slot');
  return { productionId, programInput, slots };
}

/** Checks and normalises a preset from the producer page. Throws StoreError(400). */
export function validatePreset(input) {
  const name = String(input?.name ?? '').trim();
  if (!NAME_RE.test(name)) {
    throw new StoreError(400, 'Name: letters, digits and _ only, up to 40 characters');
  }
  const positions = Number(input?.positions ?? 2);
  if (!Number.isInteger(positions) || positions < 1 || positions > MAX_POSITIONS) {
    throw new StoreError(400, `Positions: 1–${MAX_POSITIONS}`);
  }
  const linePrefix = String(input?.linePrefix ?? '').trim() || 'commentator';
  if (!PREFIX_RE.test(linePrefix)) {
    throw new StoreError(400, 'Line prefix: letters, digits, _ and - only, up to 30 characters');
  }
  const commentators = Array.from({ length: positions }, (_, i) =>
    String(input?.commentators?.[i] ?? '').trim().slice(0, 60),
  );
  const startsAt = new Date(String(input?.startsAt ?? ''));
  if (Number.isNaN(startsAt.getTime())) throw new StoreError(400, 'Broadcast date and time are required');
  let endsAt = null;
  if (input?.endsAt) {
    endsAt = new Date(String(input.endsAt));
    if (Number.isNaN(endsAt.getTime())) throw new StoreError(400, 'Broadcast end: not a valid date and time');
    if (endsAt <= startsAt) throw new StoreError(400, 'Broadcast end must be after the start');
    if (endsAt - startsAt > MAX_DURATION_HOURS * 3_600_000) {
      throw new StoreError(400, `Broadcast end: at most ${MAX_DURATION_HOURS / 24} days after the start`);
    }
  }
  const prepareHours = Number(input?.prepareHours ?? 24);
  if (!(prepareHours >= 0 && prepareHours <= 168)) throw new StoreError(400, 'Prepare: 0–168 hours before');
  const activateMinutes = Number(input?.activateMinutes ?? 30);
  if (!Number.isInteger(activateMinutes) || activateMinutes < 0 || activateMinutes > 1440) {
    throw new StoreError(400, 'Activate: 0–1440 minutes before');
  }
  const transport = TRANSPORTS.includes(input?.transport) ? input.transport : 'openlive';
  const base = {
    name, positions, linePrefix, commentators,
    startsAt: startsAt.toISOString(), endsAt: endsAt?.toISOString() ?? null,
    prepareHours, activateMinutes, transport,
    intercom: validateIntercomChoice(input?.intercom, positions),
  };
  const noContent = { sources: [], clips: [], graphics: [], pips: 0 };

  // Local SRT: no EOLPC production, so nothing to fill in or activate there.
  if (transport === 'srt') {
    return {
      ...base,
      autoActivate: false,
      content: noContent,
      openLive: null,
      srt: validateSrt(input?.srt, positions),
      webrtc: null,
    };
  }
  // WebRTC gateway: the commentator pages connect to it directly; nothing to create or activate either.
  if (transport === 'webrtc') {
    return {
      ...base,
      autoActivate: false,
      content: noContent,
      openLive: null,
      srt: null,
      webrtc: validateWebrtc(input?.webrtc, positions),
    };
  }

  const autoActivate = input?.autoActivate === true;
  // The watched input gets an undelayed commentator preview unless turned off.
  const sourcePreview = input?.sourcePreview !== false;
  // An existing EOLPC production keeps its own content: only guest slots are added.
  const openLive = validateEolpcChoice(input?.openLive, positions);
  if (openLive) return { ...base, autoActivate, sourcePreview, content: noContent, openLive, srt: null, webrtc: null };

  const c = input?.content ?? {};
  const sources = idList(c.sources, 'Sources', MAX_INPUTS);
  if (!sources.length) throw new StoreError(400, 'Pick at least one incoming source');
  const clips = idList(c.clips, 'Clips', MAX_INPUTS);
  const graphics = idList(c.graphics, 'Graphics (DSK)', MAX_GRAPHICS);
  if (sources.length + clips.length + positions > MAX_INPUTS) {
    throw new StoreError(400, `Sources, clips and commentator positions together: at most ${MAX_INPUTS} mixer inputs`);
  }
  const pips = Number(c.pips ?? 0);
  if (!Number.isInteger(pips) || pips < 0 || pips > MAX_PIPS) throw new StoreError(400, `PiPs: 0–${MAX_PIPS}`);

  return { ...base, autoActivate, sourcePreview, content: { sources, clips, graphics, pips }, openLive: null, srt: null, webrtc: null };
}

const publicDoc = (d) => ({
  id: d._id,
  rev: d._rev,
  name: d.name,
  positions: d.positions,
  linePrefix: d.linePrefix,
  commentators: d.commentators ?? [],
  startsAt: d.startsAt ?? null,
  endsAt: d.endsAt ?? null,
  prepareHours: d.prepareHours ?? 24,
  autoActivate: d.autoActivate ?? false,
  activateMinutes: d.activateMinutes ?? 30,
  content: d.content ?? { sources: [], clips: [], graphics: [], pips: 0 },
  transport: d.transport ?? 'openlive',
  // EOLPC only; not set (saved before it existed) = on.
  sourcePreview: (d.transport ?? 'openlive') === 'openlive' && d.sourcePreview !== false,
  openLive: d.openLive ?? null,
  intercom: d.intercom ?? { productionId: null, lines: [] },
  srt: d.srt ?? null,
  webrtc: d.webrtc ?? null,
  status: d.status ?? 'draft',
  prepared: d.prepared ?? null,
  owned: d.owned ?? null,
  error: d.error ?? null,
  lastAttemptAt: d.lastAttemptAt ?? null,
  activatedAt: d.activatedAt ?? null,
  activateError: d.activateError ?? null,
  lastActivateAttempt: d.lastActivateAttempt ?? null,
  stoppedAt: d.stoppedAt ?? null,
  stopError: d.stopError ?? null,
  lastStopAttempt: d.lastStopAttempt ?? null,
  updatedAt: d.updatedAt,
});

const byStart = (a, b) => String(a.startsAt ?? '').localeCompare(String(b.startsAt ?? '')) || a.name.localeCompare(b.name);

const conflict = () => new StoreError(409, 'Someone else changed this production; reload and try again');

// ---------------------------------------------------------------------------

class CouchStore {
  constructor({ url, user, password, db, cacheFile }) {
    this.base = `${url.replace(/\/+$/, '')}/${encodeURIComponent(db)}`;
    this.auth = user ? `Basic ${Buffer.from(`${user}:${password ?? ''}`).toString('base64')}` : undefined;
    this.cacheFile = cacheFile;
    this.kind = 'couchdb';
    this.ready = null;
  }

  async request(method, docPath = '', body) {
    let res;
    try {
      res = await fetch(`${this.base}${docPath}`, {
        method,
        headers: {
          accept: 'application/json',
          ...(this.auth ? { authorization: this.auth } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      throw new StoreError(503, `Production database unreachable: ${err.cause?.code ?? err.cause?.message ?? err.message}`);
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403) throw new StoreError(503, 'Production database refused the login (PRODUCTIONS_DB_USER / _PASSWORD)');
    return { status: res.status, ok: res.ok, data };
  }

  /** Creates the database on first use. */
  ensure() {
    this.ready ??= this.request('PUT').then((r) => {
      if (!r.ok && r.status !== 412) throw new StoreError(503, `Production database: HTTP ${r.status} ${r.data.reason ?? ''}`);
    }).catch((err) => {
      this.ready = null;
      throw err;
    });
    return this.ready;
  }

  async list() {
    try {
      await this.ensure();
      const r = await this.request('GET', '/_all_docs?include_docs=true');
      if (!r.ok) throw new StoreError(503, `Production database: HTTP ${r.status}`);
      const items = r.data.rows.map((row) => row.doc).filter((d) => d?.type === 'production').map(publicDoc).sort(byStart);
      await fs.writeFile(this.cacheFile, JSON.stringify(items, null, 2)).catch(() => {});
      return { items, offline: false };
    } catch (err) {
      const cached = await fs.readFile(this.cacheFile, 'utf8').then(JSON.parse).catch(() => null);
      if (!cached) throw err;
      return { items: cached, offline: true, error: err.message };
    }
  }

  async getDoc(id) {
    await this.ensure();
    const r = await this.request('GET', `/${encodeURIComponent(id)}`);
    if (r.status === 404) throw new StoreError(404, 'Production not found');
    if (!r.ok) throw new StoreError(502, `Read failed: HTTP ${r.status}`);
    return r.data;
  }

  async putDoc(doc) {
    const r = await this.request('PUT', `/${encodeURIComponent(doc._id)}`, doc);
    if (r.status === 409) throw conflict();
    if (!r.ok) throw new StoreError(502, `Save failed: HTTP ${r.status} ${r.data.reason ?? ''}`);
    return publicDoc({ ...doc, _rev: r.data.rev });
  }

  async assertUniqueName(name, exceptId) {
    const { items, offline } = await this.list();
    if (offline) throw new StoreError(503, 'Production database unreachable; editing needs it');
    if (items.some((p) => p.name === name && p.id !== exceptId)) {
      throw new StoreError(409, `A production called "${name}" already exists`);
    }
  }

  async create(input) {
    const preset = validatePreset(input);
    await this.assertUniqueName(preset.name);
    return this.putDoc({ _id: `production_${crypto.randomUUID()}`, type: 'production', ...preset, status: 'draft', updatedAt: new Date().toISOString() });
  }

  async update(id, input) {
    const preset = validatePreset(input);
    await this.assertUniqueName(preset.name, id);
    const current = await this.getDoc(id);
    if (current._rev !== input.rev) throw conflict();
    return this.putDoc({ ...current, ...preset, ...rescheduled(current, preset), updatedAt: new Date().toISOString() });
  }

  /** Records server-side state; retried on conflicts with edits made at the same time. */
  async setServerFields(id, fields) {
    for (let attempt = 0; ; attempt++) {
      const current = await this.getDoc(id);
      try {
        return await this.putDoc({ ...current, ...pick(fields, SERVER_FIELDS) });
      } catch (err) {
        if (err.status !== 409 || attempt >= 4) throw err;
      }
    }
  }

  async remove(id, rev) {
    const r = await this.request('DELETE', `/${encodeURIComponent(id)}?rev=${encodeURIComponent(rev ?? '')}`);
    if (r.status === 409) throw conflict();
    if (!r.ok && r.status !== 404) throw new StoreError(502, `Delete failed: HTTP ${r.status} ${r.data.reason ?? ''}`);
  }
}

/**
 * A new start time (or switching activation on) schedules the activation again;
 * a new start or end time also schedules the stop again.
 */
const rescheduled = (current, preset) => ({
  ...(current.startsAt !== preset.startsAt || (!current.autoActivate && preset.autoActivate)
    ? { activatedAt: null, activateError: null, lastActivateAttempt: null }
    : {}),
  ...(current.startsAt !== preset.startsAt || (current.endsAt ?? null) !== preset.endsAt
    ? { stoppedAt: null, stopError: null, lastStopAttempt: null }
    : {}),
});

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]]));

// ---------------------------------------------------------------------------

class FileStore {
  constructor(file) {
    this.file = file;
    this.kind = 'file';
    this.queue = Promise.resolve();
  }

  async read() {
    return fs.readFile(this.file, 'utf8').then(JSON.parse).catch(() => []);
  }

  /** Serialises read-modify-write cycles. */
  change(fn) {
    const run = this.queue.then(async () => {
      const docs = await this.read();
      const result = fn(docs);
      await fs.writeFile(this.file, JSON.stringify(docs, null, 2));
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  async list() {
    return { items: (await this.read()).map(publicDoc).sort(byStart), offline: false };
  }

  create(input) {
    const preset = validatePreset(input);
    return this.change((docs) => {
      if (docs.some((d) => d.name === preset.name)) throw new StoreError(409, `A production called "${preset.name}" already exists`);
      const doc = { _id: `production_${crypto.randomUUID()}`, _rev: '1', type: 'production', ...preset, status: 'draft', updatedAt: new Date().toISOString() };
      docs.push(doc);
      return publicDoc(doc);
    });
  }

  update(id, input) {
    const preset = validatePreset(input);
    return this.change((docs) => {
      const i = docs.findIndex((d) => d._id === id);
      if (i < 0) throw new StoreError(404, 'Production not found');
      if (docs[i]._rev !== input.rev) throw conflict();
      if (docs.some((d) => d.name === preset.name && d._id !== id)) throw new StoreError(409, `A production called "${preset.name}" already exists`);
      docs[i] = { ...docs[i], ...preset, ...rescheduled(docs[i], preset), _rev: String(Number(docs[i]._rev) + 1), updatedAt: new Date().toISOString() };
      return publicDoc(docs[i]);
    });
  }

  setServerFields(id, fields) {
    return this.change((docs) => {
      const i = docs.findIndex((d) => d._id === id);
      if (i < 0) throw new StoreError(404, 'Production not found');
      docs[i] = { ...docs[i], ...pick(fields, SERVER_FIELDS), _rev: String(Number(docs[i]._rev) + 1) };
      return publicDoc(docs[i]);
    });
  }

  remove(id, rev) {
    return this.change((docs) => {
      const i = docs.findIndex((d) => d._id === id);
      if (i < 0) return;
      if (docs[i]._rev !== rev) throw conflict();
      docs.splice(i, 1);
    });
  }
}

// ---------------------------------------------------------------------------

export function openProductionStore(root, env) {
  if (env.PRODUCTIONS_DB_URL) {
    return new CouchStore({
      url: env.PRODUCTIONS_DB_URL,
      user: env.PRODUCTIONS_DB_USER,
      password: env.PRODUCTIONS_DB_PASSWORD,
      db: env.PRODUCTIONS_DB_NAME || 'commentary_productions',
      cacheFile: path.join(root, '.productions-cache.json'),
    });
  }
  return new FileStore(path.join(root, 'productions.json'));
}
