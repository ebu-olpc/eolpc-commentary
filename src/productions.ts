// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { listIntercomProductions, type IntercomProduction } from './intercom';
import { emptyEndpoint, srtFields, type SrtEndpoint, type SrtSettings } from './srt-form';
import { h, store } from './util';

/**
 * Productions on the producer page: tiles of the planned and prepared shows,
 * and behind the cog a manager to add, edit, duplicate and delete them. The
 * list lives on the server (CouchDB or productions.json). The server prepares
 * a production (creates its EOLPC and intercom productions) the set number
 * of hours before the broadcast, or when "Prepare now" is pressed, and deletes
 * it some days after the broadcast.
 *
 * A production gets its program from EOLPC, or from a local SRT
 * production (vMix, an OB van, an encoder): then only its intercom is created,
 * and Local commentary on each commentator's computer handles the SRT.
 */

export interface PreparedPosition {
  index: number;
  label: string;
  /** EOLPC guest slot; null in a local SRT production. */
  mixerInput: string | null;
  intercomLineId: string | null;
  /** The intercom line the position talks on (its label, unless an existing line was picked). */
  lineName?: string | null;
}

export interface Prepared {
  name: string;
  openLiveProductionId: string | null;
  intercomProductionId: string;
  /** The input the commentators watch (the main source, or the picked program input). */
  programInput?: string | null;
  /** That input has a commentator preview: an undelayed WHEP output once EOLPC runs. */
  preview?: boolean;
  created: { openLive: boolean; intercom: boolean };
  positions: PreparedPosition[];
  warnings: string[];
  at: string;
}

export interface Preset {
  id: string;
  rev: string;
  name: string;
  positions: number;
  linePrefix: string;
  commentators: string[];
  startsAt: string | null;
  /** Broadcast end: the production is stopped then. */
  endsAt: string | null;
  prepareHours: number;
  autoActivate: boolean;
  /** EOLPC: the watched input gets an undelayed commentator preview (default on). */
  sourcePreview?: boolean;
  activateMinutes: number;
  content: { sources: string[]; clips: string[]; graphics: string[]; pips: number };
  transport: 'openlive' | 'srt' | 'webrtc';
  /** An existing EOLPC production to use (null: one is created with the name). */
  openLive: EolpcChoice | null;
  /** An existing intercom production to use (productionId null: one is created with the name). */
  intercom: IntercomChoice;
  srt: SrtSettings | null;
  webrtc: WebrtcSettings | null;
  status: 'draft' | 'prepared' | 'error';
  prepared: Prepared | null;
  owned?: { added?: { slots: unknown[]; lines: unknown[] } } | null;
  error: string | null;
  lastAttemptAt: string | null;
  activatedAt: string | null;
  activateError: string | null;
  stoppedAt: string | null;
  stopError: string | null;
}

/** One WHIP or WHEP address of a WebRTC gateway, with its bearer token (may be empty). */
export interface GatewayEndpoint {
  url: string;
  token: string;
}

/** A WebRTC gateway production (docs/WEBRTC-GATEWAY.md): the pages connect to it directly. */
export interface WebrtcSettings {
  input: GatewayEndpoint;
  pgm: GatewayEndpoint | null;
  /** One commentary WHIP address per position. */
  outputs: GatewayEndpoint[];
  video: 'none' | 'webcam';
  decoderDelay: number;
  turn: { urls: string; username: string; credential: string } | null;
}

/** Productions whose program does not come from EOLPC: running = a commentator receives it. */
export const withoutEolpc = (p: Preset) => p.transport !== 'openlive';

/** "Local SRT", "WebRTC gateway", "EOLPC". */
export const transportName = (p: Preset) => (p.transport === 'srt' ? 'Local SRT' : p.transport === 'webrtc' ? 'WebRTC gateway' : 'EOLPC');

/** Per position: an existing guest slot (mixer input) or 'new'. */
export interface EolpcChoice {
  productionId: string;
  programInput: string;
  slots: string[];
}

/** Per position: an existing line id or 'new'. */
export interface IntercomChoice {
  productionId: string | null;
  lines: string[];
}

interface OlProduction {
  _id?: string;
  id?: string;
  name: string;
  status: string;
  sources?: { sourceId: string; mixerInput: string; returnFeed?: { synced: string } }[];
}

const olId = (p: OlProduction) => p.id ?? p._id ?? '';
const inputNumber = (input: string) => Number(input.replace(/\D/g, ''));

export interface EolpcState {
  status: string;
}

export interface ListMeta {
  offline: boolean;
  error?: string;
  store: 'couchdb' | 'file';
  retentionDays: number;
  preparing: string[];
  activating: string[];
  stopping?: string[];
  /** Live state of each prepared production in EOLPC (null when unknown). */
  openLive: Record<string, EolpcState | null>;
  onAir: Record<string, string[]>;
  /** Commentator pages open, and those whose program is running, per production. */
  desks?: Record<string, { connected: string[]; running: string[]; webrtc?: Record<string, string[]> }>;
}

interface ListResponse extends ListMeta {
  items: Preset[];
}

interface Options {
  headers: () => Record<string, string>;
  /** Called with the production opened on the page (or null), after every refresh. */
  onOpen: (preset: Preset | null, meta: ListMeta) => void;
  /** Called when the server no longer accepts the sign-in or key (HTTP 401). */
  onUnauthorized: () => void;
  /** Opens the producer's Control for a running production. */
  onControl: (preset: Preset) => void;
}

interface LibrarySource {
  id: string;
  name: string;
  streamType: string;
}

interface LibraryGraphic {
  id: string;
  name: string;
}

/** EOLPC and intercom productions that already exist. */
interface Existing {
  openLive: OlProduction[];
  intercom: IntercomProduction[];
  errors: string[];
}

const MAX_POSITIONS = 4;
const MAX_INPUTS = 16;
const MAX_GRAPHICS = 4;
const MAX_PIPS = 4;
const HOUR = 3_600_000;

function cogIcon(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '20');
  svg.setAttribute('height', '20');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('fill', 'currentColor');
  path.setAttribute(
    'd',
    'M19.14 12.94a7.07 7.07 0 0 0 .05-.94 7.07 7.07 0 0 0-.05-.94l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.6-.22l-2.39.96a7.03 7.03 0 0 0-1.63-.94l-.36-2.54a.5.5 0 0 0-.5-.42h-3.84a.5.5 0 0 0-.5.42l-.36 2.54c-.59.24-1.13.55-1.63.94l-2.39-.96a.5.5 0 0 0-.6.22L2.65 8.84a.5.5 0 0 0 .12.64l2.03 1.58a7.07 7.07 0 0 0 0 1.88l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32c.13.22.39.3.6.22l2.39-.96c.5.39 1.04.7 1.63.94l.36 2.54c.04.24.25.42.5.42h3.84c.25 0 .46-.18.5-.42l.36-2.54c.59-.24 1.13-.55 1.63-.94l2.39.96c.22.08.47 0 .6-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58ZM12 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Z',
  );
  svg.append(path);
  return svg;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "Sun 18.10. 18:00" in the viewer's time zone, 24-hour clock (year added when not this year). */
export const formatTime = (iso: string | number | null) => {
  if (iso === null) return '—';
  const d = new Date(iso);
  const weekday = d.toLocaleDateString(undefined, { weekday: 'short' });
  const year = d.getFullYear() === new Date().getFullYear() ? '' : String(d.getFullYear());
  return `${weekday} ${d.getDate()}.${d.getMonth() + 1}.${year} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const toDateInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const toTimeInput = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const TIME_RE = /^([01]?\d|2[0-3])[:.]([0-5]\d)$/;

/** The viewer's time zone, e.g. "Europe/Helsinki, UTC+3". */
function zoneLabel(at: Date): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const offset = -at.getTimezoneOffset();
  const hours = `${offset >= 0 ? '+' : '−'}${Math.floor(Math.abs(offset) / 60)}${Math.abs(offset) % 60 ? `:${pad(Math.abs(offset) % 60)}` : ''}`;
  return `${zone}, UTC${hours}`;
}

const lineNames = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix || 'commentator'}${i + 1}`);

/** jalkapallo_1018 → jalkapallo_1019, show → show_2 */
function nextName(name: string, taken: Set<string>): string {
  const m = name.match(/^(.*?)(\d+)$/);
  for (let i = 1; i < 1000; i++) {
    const candidate = m ? `${m[1]}${String(Number(m[2]) + i).padStart(m[2].length, '0')}` : `${name}_${i + 1}`;
    if (!taken.has(candidate)) return candidate.slice(0, 40);
  }
  return `${name}_copy`.slice(0, 40);
}

export const prepareAt = (p: Preset) => (p.startsAt ? new Date(p.startsAt).getTime() - p.prepareHours * HOUR : null);
export const activateAt = (p: Preset) =>
  p.startsAt && p.autoActivate ? new Date(p.startsAt).getTime() - p.activateMinutes * 60_000 : null;

/** Is the production running: EOLPC started, or (local SRT, WebRTC gateway) a commentator's program running. */
export function isRunning(p: Preset, meta: ListMeta | undefined): boolean {
  if (withoutEolpc(p)) return !!meta?.desks?.[p.id]?.running.length;
  return meta?.openLive?.[p.id]?.status === 'active';
}

/** Whether Control has something to show: the production running, or a commentator at the desk. */
export const canControl = (p: Preset, meta: ListMeta | undefined): boolean =>
  p.status === 'prepared' && (isRunning(p, meta) || !!meta?.desks?.[p.id]?.connected.length);

/**
 * Whether Stop has something to stop: EOLPC running or starting, a
 * commentator at the desk, or (local SRT, WebRTC gateway) not stopped yet.
 */
export function canStop(p: Preset, meta: ListMeta | undefined): boolean {
  if (p.status !== 'prepared' || meta?.stopping?.includes(p.id)) return false;
  if (meta?.desks?.[p.id]?.connected.length) return true;
  if (withoutEolpc(p)) return !p.stoppedAt;
  const ol = meta?.openLive?.[p.id]?.status;
  return ol === 'active' || ol === 'activating' || !!meta?.activating.includes(p.id);
}

/** Asks, then stops the production (EOLPC off, commentators sent out of the desk). */
export async function confirmStop(p: Preset, headers: Record<string, string>): Promise<boolean> {
  const what =
    withoutEolpc(p)
      ? 'Commentators are sent out of the desk and cannot rejoin until it is started again.'
      : `Its EOLPC production is stopped and commentators are sent out of the desk.${
          p.openLive?.productionId ? '\n\nThat EOLPC production was not made by this app: everything else in it stops too.' : ''
        }`;
  if (!confirm(`Stop "${p.name}" now?\n\n${what}`)) return false;
  const res = await fetch(`/producer-api/productions/${encodeURIComponent(p.id)}/stop`, { method: 'POST', headers });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
  return true;
}

/**
 * Short status for tiles and rows:
 *   Planned → Ready (not started) → Starting… → Running → (On air while a commentator talks)
 * EOLPC: running = its EOLPC production is active. Local SRT: running =
 * a commentator's Local commentary receives the program.
 */
export function statusText(p: Preset, meta: ListMeta | undefined): { text: string; cls: string } {
  if (meta?.preparing.includes(p.id)) return { text: 'Preparing…', cls: 'pending' };
  if (meta?.activating.includes(p.id)) return { text: 'Starting…', cls: 'pending' };
  if (meta?.stopping?.includes(p.id)) return { text: 'Stopping…', cls: 'pending' };
  if (meta?.onAir[p.id]?.length) return { text: 'Running · on air', cls: 'live' };
  const desks = meta?.desks?.[p.id];
  if (withoutEolpc(p)) {
    if (desks?.running.length) return { text: `Running · ${desks.running.length} commentator${desks.running.length > 1 ? 's' : ''}`, cls: 'ok' };
    if (desks?.connected.length) return { text: `Starting… (${p.transport === 'srt' ? 'SRT' : 'WebRTC'} connecting)`, cls: 'pending' };
  } else {
    const ol = meta?.openLive?.[p.id];
    if (ol?.status === 'active') return { text: 'Running', cls: 'ok' };
    if (ol?.status === 'activating') return { text: 'Starting…', cls: 'pending' };
    if (p.status === 'prepared' && p.activateError && !p.activatedAt) return { text: 'Start failed', cls: 'bad' };
    if (p.status === 'prepared' && p.activatedAt && !p.stoppedAt && !ol) return { text: 'Started (EOLPC state unknown)', cls: 'pending' };
  }
  if (p.status === 'prepared' && p.stopError && !p.stoppedAt) return { text: 'Stop failed', cls: 'bad' };
  if (p.status === 'prepared' && p.stoppedAt) return { text: `Stopped ${formatTime(p.stoppedAt)}`, cls: '' };
  if (p.status === 'prepared') return { text: p.prepared?.warnings.length ? 'Ready, with warnings (not started)' : 'Ready (not started)', cls: 'ready' };
  if (p.status === 'error') return { text: 'Setup failed', cls: 'bad' };
  return { text: `Planned · ready ${formatTime(prepareAt(p))}`, cls: '' };
}

export function mountProductions(card: HTMLElement, opts: Options): { refresh: () => Promise<void> } {
  let data: ListResponse | undefined;
  let view: 'pick' | 'manage' = 'pick';
  /** Preset being edited, a prefilled new one, or nothing. */
  let editing: { preset?: Preset; prefill?: Partial<Preset> } | null = null;
  let openId: string | null = store.get('openProduction', null);
  let pollTimer: number | undefined;
  let library: { sources: LibrarySource[]; graphics: LibraryGraphic[] } | null = null;
  // Whether this server has EOLPC at all; without it, productions are local SRT.
  let eolpcConfigured = true;
  void fetch('/config')
    .then((r) => r.json())
    .then((c: { openLive: boolean }) => (eolpcConfigured = c.openLive))
    .catch(() => undefined);
  const msg = h('p', { class: 'muted' });

  const fail = (err: unknown) => {
    msg.textContent = (err as Error).message;
    msg.className = 'error';
  };

  async function call(method: string, path: string, body?: unknown) {
    const res = await fetch(path, {
      method,
      headers: opts.headers(),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const out = await res.json().catch(() => ({}));
    if (res.status === 401) opts.onUnauthorized();
    if (!res.ok) throw Object.assign(new Error(out.error ?? `HTTP ${res.status}`), { status: res.status });
    return out;
  }

  async function refresh() {
    window.clearTimeout(pollTimer);
    try {
      data = (await call('GET', '/producer-api/productions')) as ListResponse;
      if (msg.className === 'error' && !editing) msg.textContent = '';
    } catch (err) {
      // Signed out or expired: stop polling until the page unlocks again.
      if ((err as { status?: number }).status === 401) return;
      fail(err);
    }
    // Poll quickly while something is being prepared, slowly otherwise.
    // Quickly while something is being prepared or started, often while a production is open (its state shows there).
    pollTimer = window.setTimeout(() => void refresh(), data?.preparing.length || data?.activating.length || data?.stopping?.length ? 2000 : openId ? 5000 : 20_000);
    if (!editing) render();
    const open = data?.items.find((p) => p.id === openId) ?? null;
    if (data) opts.onOpen(open, data);
  }

  function openProduction(p: Preset | null) {
    openId = p?.id ?? null;
    store.set('openProduction', openId);
    render();
    if (data) opts.onOpen(p, data);
  }

  async function loadLibrary() {
    if (library) return library;
    const get = async (path: string) => {
      const res = await fetch(path, { headers: opts.headers() });
      if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
      const body = await res.json();
      return Array.isArray(body) ? body : (Object.values(body).find(Array.isArray) ?? []);
    };
    const [sources, graphics] = await Promise.all([get('/ol/api/v1/sources'), get('/ol/api/v1/graphics')]);
    library = {
      sources: (sources as LibrarySource[]).sort((a, b) => a.name.localeCompare(b.name)),
      graphics: (graphics as LibraryGraphic[]).sort((a, b) => a.name.localeCompare(b.name)),
    };
    return library;
  }

  // ---- Picker ----
  function renderPicker() {
    const cog = h('button', { type: 'button', class: 'icon', title: 'Manage productions', 'aria-label': 'Manage productions' });
    cog.append(cogIcon());
    cog.addEventListener('click', () => {
      view = 'manage';
      render();
    });

    const items = data?.items ?? [];
    const now = Date.now();
    const tiles = h('div', { class: 'tiles' });
    for (const p of items) {
      const st = statusText(p, data);
      const past = p.startsAt && new Date(p.startsAt).getTime() < now - 12 * HOUR;
      const tile = h(
        'button',
        { type: 'button', class: `tile${p.id === openId ? ' active' : ''}${past ? ' past' : ''}`, 'aria-pressed': String(p.id === openId) },
        h('span', { class: 'tile-name' }, p.name),
        h('span', { class: 'tile-meta' }, formatTime(p.startsAt)),
        h('span', { class: `tile-status ${st.cls}` }, st.text),
      );
      tile.addEventListener('click', () => openProduction(p.id === openId ? null : p));
      tiles.append(tile);
    }
    if (!items.length) tiles.append(h('p', { class: 'muted' }, 'No productions yet. Use the cog to add one.'));

    card.replaceChildren(
      h('div', { class: 'card-head' }, h('h2', {}, 'Productions'), cog),
      data?.offline ? h('p', { class: 'error' }, `Production database unreachable, showing the last saved list. ${data.error ?? ''}`) : '',
      tiles,
      msg,
    );
  }

  // ---- Manager ----
  function renderManager() {
    const done = h('button', { type: 'button' }, 'Done');
    done.addEventListener('click', () => {
      view = 'pick';
      editing = null;
      msg.textContent = '';
      render();
    });
    const readOnly = !!data?.offline;
    const where =
      data?.store === 'couchdb' ? 'Saved in the production database, shared by every machine that uses it.' : 'Saved in productions.json on this computer.';
    const items = data?.items ?? [];

    const rows = h('div', { class: 'preset-list' });
    for (const p of items) {
      const st = statusText(p, data);
      const edit = h('button', { type: 'button', disabled: readOnly }, 'Edit');
      edit.addEventListener('click', () => startEdit({ preset: p }));
      const dup = h('button', { type: 'button', disabled: readOnly }, 'Duplicate');
      dup.addEventListener('click', () => {
        const dayLater = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 24 * HOUR).toISOString() : null);
        startEdit({ prefill: { ...p, name: nextName(p.name, new Set(items.map((x) => x.name))), startsAt: dayLater(p.startsAt), endsAt: dayLater(p.endsAt) } });
      });
      const stop = h('button', { type: 'button', disabled: readOnly || !canStop(p, data) }, 'Stop');
      stop.addEventListener('click', async () => {
        stop.disabled = true;
        try {
          await confirmStop(p, opts.headers());
        } catch (err) {
          fail(err);
        }
        await refresh();
      });
      const control = h('button', { type: 'button', class: 'primary', hidden: !canControl(p, data), title: 'See and adjust the commentators’ audio' }, 'Control');
      control.addEventListener('click', () => opts.onControl(p));
      const del = h('button', { type: 'button', class: 'danger', disabled: readOnly }, 'Delete');
      del.addEventListener('click', async () => {
        const made = [p.prepared?.created.openLive && 'EOLPC', p.prepared?.created.intercom && 'Open Intercom'].filter(Boolean);
        const added = (p.owned?.added?.slots.length ?? 0) + (p.owned?.added?.lines.length ?? 0);
        const also =
          (made.length ? `\n\nIts ${made.join(' and ')} production is deleted too (not while it is on air).` : '') +
          (added ? `\n\nThe guest slots and intercom lines it added to existing productions are removed; those productions themselves stay.` : '');
        if (!confirm(`Delete "${p.name}"?${also}\n\nCommentator links for it stop working.`)) return;
        try {
          await call('DELETE', `/producer-api/productions/${encodeURIComponent(p.id)}`);
          if (openId === p.id) openProduction(null);
          await refresh();
        } catch (err) {
          fail(err);
        }
      });
      rows.append(
        h(
          'div',
          { class: 'preset-row' },
          h('span', {}, h('strong', {}, p.name), h('br'), h('span', { class: 'muted' }, `${formatTime(p.startsAt)} · ${p.positions} × ${p.linePrefix} · ${transportName(p)}`)),
          h('span', { class: `tile-status ${st.cls}` }, st.text),
          h('span', { class: 'row' }, control, stop, edit, dup, del),
        ),
      );
    }
    if (!items.length) rows.append(h('p', { class: 'muted' }, 'No productions yet.'));

    const add = h('button', { type: 'button', class: 'primary', disabled: readOnly }, 'New production');
    add.addEventListener('click', () => startEdit({}));

    card.replaceChildren(
      h('div', { class: 'card-head' }, h('h2', {}, 'Manage productions'), done),
      h('p', { class: 'muted' }, `${where} Each production is deleted ${data?.retentionDays ?? 7} days after its broadcast (its end, if set), with the EOLPC and Open Intercom productions it created (unless on air).`),
      readOnly ? h('p', { class: 'error' }, 'The production database cannot be reached, so the list cannot be changed now.') : '',
      rows,
      add,
      msg,
    );
  }

  async function startEdit(target: { preset?: Preset; prefill?: Partial<Preset> }) {
    editing = target;
    msg.textContent = '';
    card.replaceChildren(h('p', { class: 'muted' }, eolpcConfigured ? 'Loading EOLPC sources and graphics…' : 'Loading…'));
    // A local SRT production needs nothing from EOLPC, so a failure here only affects EOLPC.
    let lib: Awaited<ReturnType<typeof loadLibrary>> | null = null;
    let libError = '';
    if (eolpcConfigured) {
      try {
        lib = await loadLibrary();
      } catch (err) {
        libError = (err as Error).message;
      }
    }
    // The productions that already exist, to pick from instead of creating new ones.
    const existing: Existing = { openLive: [], intercom: [], errors: [] };
    await Promise.all([
      eolpcConfigured
        ? fetch('/ol/api/v1/productions', { headers: opts.headers() })
            .then(async (r) => {
              if (!r.ok) throw new Error(`HTTP ${r.status}`);
              const body = await r.json();
              existing.openLive = ((Array.isArray(body) ? body : (body.productions ?? [])) as OlProduction[]).sort((a, b) => a.name.localeCompare(b.name));
            })
            .catch((err) => existing.errors.push(`EOLPC productions could not be loaded: ${(err as Error).message}`))
        : undefined,
      listIntercomProductions(opts.headers())
        .then((list) => (existing.intercom = list.sort((a, b) => a.name.localeCompare(b.name))))
        .catch((err) => existing.errors.push(`Intercom productions could not be loaded: ${(err as Error).message}`)),
    ]);
    if (!editing) return;
    card.replaceChildren(form(target, lib, libError, existing), msg);
  }

  function checkList<T extends { id: string; name: string }>(items: T[], selected: string[], label: (item: T) => string, onChange: () => void) {
    const box = h('div', { class: 'checks' });
    const inputs: HTMLInputElement[] = [];
    for (const item of items) {
      const input = h('input', { type: 'checkbox', value: item.id });
      input.checked = selected.includes(item.id);
      input.addEventListener('change', onChange);
      inputs.push(input);
      box.append(h('label', { class: 'row' }, input, label(item)));
    }
    if (!items.length) box.append(h('p', { class: 'muted' }, 'None in EOLPC.'));
    // Keep the saved order, then new picks in list order.
    const values = () => {
      const picked = inputs.filter((i) => i.checked).map((i) => i.value);
      return [...selected.filter((id) => picked.includes(id)), ...picked.filter((id) => !selected.includes(id))];
    };
    return { box, values, inputs };
  }

  function form(
    target: { preset?: Preset; prefill?: Partial<Preset> },
    olLib: { sources: LibrarySource[]; graphics: LibraryGraphic[] } | null,
    libError: string,
    existing: Existing,
  ) {
    const p = target.preset;
    const v: Partial<Preset> = p ?? target.prefill ?? {};
    const locked = p?.status === 'prepared';
    const content = v.content ?? { sources: [], clips: [], graphics: [], pips: 0 };
    const lib = olLib ?? { sources: [], graphics: [] };

    const name = h('input', { type: 'text', value: v.name ?? '', placeholder: 'jalkapallo_1018', pattern: '[A-Za-z0-9_]{1,40}', required: true, disabled: locked });
    const defaultStart = new Date(Date.now() + 24 * HOUR);
    defaultStart.setHours(18, 0, 0, 0);
    const start = v.startsAt ? new Date(v.startsAt) : defaultStart;
    // Date picker plus a plain 24-hour time field: datetime-local follows the
    // browser locale and may show a 12-hour clock.
    const startDate = h('input', { type: 'date', value: toDateInput(start), required: true });
    const startTime = h('input', {
      type: 'text',
      value: toTimeInput(start),
      required: true,
      inputmode: 'numeric',
      placeholder: '18:00',
      pattern: '([01]?[0-9]|2[0-3])[:.][0-5][0-9]',
      title: '24-hour time, e.g. 18:00',
      class: 'time',
    });
    const nowBtn = h('button', { type: 'button' }, 'Start now');
    // Optional end: empty time = no end. On the start's day, a time before the start means the next day.
    const end = v.endsAt ? new Date(v.endsAt) : null;
    const endDate = h('input', { type: 'date', value: toDateInput(end ?? start) });
    const endTime = h('input', {
      type: 'text',
      value: end ? toTimeInput(end) : '',
      inputmode: 'numeric',
      placeholder: 'none',
      pattern: '([01]?[0-9]|2[0-3])[:.][0-5][0-9]',
      title: '24-hour time, e.g. 20:00. Leave empty for no end.',
      class: 'time',
    });
    const zone = h('span', { class: 'muted' });
    const readAt = (date: HTMLInputElement, time: HTMLInputElement): Date | null => {
      const t = time.value.trim().match(TIME_RE);
      const [y, mo, d] = date.value.split('-').map(Number);
      if (!t || !y) return null;
      return new Date(y, mo - 1, d, Number(t[1]), Number(t[2]));
    };
    const readStart = () => readAt(startDate, startTime);
    /** null = no end; undefined = not a valid time. */
    const readEnd = (): Date | null | undefined => {
      if (!endTime.value.trim()) return null;
      const at = readAt(endDate, endTime);
      if (!at) return undefined;
      const s = readStart();
      if (s && endDate.value === startDate.value && at <= s) at.setDate(at.getDate() + 1);
      return at;
    };
    const showZone = () => {
      const e = readEnd();
      const s = readStart();
      zone.textContent = `Your local time (${zoneLabel(s ?? new Date())}). Everyone sees it in their own time zone.${
        e && s ? ` Runs ${formatTime(s.getTime())} – ${formatTime(e.getTime())}.` : ''
      }`;
    };
    // The end date follows the start date until an end time is typed.
    let endDateTouched = !!end;
    endDate.addEventListener('change', () => {
      endDateTouched = true;
      showZone();
    });
    nowBtn.addEventListener('click', () => {
      const now = new Date();
      startDate.value = toDateInput(now);
      startTime.value = toTimeInput(now);
      if (!endDateTouched) endDate.value = startDate.value;
      showZone();
    });
    startDate.addEventListener('change', () => {
      if (!endDateTouched) endDate.value = startDate.value;
      showZone();
    });
    for (const input of [startTime, endTime]) {
      input.addEventListener('blur', () => {
        // Accept 1800, 18.00 and 9:00 as well.
        const raw = input.value.trim().replace(/^(\d{1,2})(\d{2})$/, '$1:$2');
        const t = raw.match(TIME_RE);
        if (t) input.value = `${pad(Number(t[1]))}:${t[2]}`;
        showZone();
      });
    }
    showZone();
    const prepareHours = h('input', { type: 'number', min: '0', max: '168', value: String(v.prepareHours ?? 24) });
    const autoActivate = h('input', { type: 'checkbox' });
    autoActivate.checked = v.autoActivate ?? false;
    const sourcePreview = h('input', { type: 'checkbox' });
    sourcePreview.checked = v.sourcePreview ?? true;
    const activateMinutes = h('input', { type: 'number', min: '0', max: '1440', value: String(v.activateMinutes ?? 30), class: 'minutes' });
    const syncActivate = () => (activateMinutes.disabled = !autoActivate.checked);
    autoActivate.addEventListener('change', syncActivate);
    syncActivate();
    const positions = h(
      'select',
      {},
      ...Array.from({ length: MAX_POSITIONS }, (_, i) =>
        h('option', { value: String(i + 1), selected: (v.positions ?? 1) === i + 1 }, String(i + 1)),
      ),
    );
    const prefix = h('input', { type: 'text', value: v.linePrefix ?? '', placeholder: 'commentator', pattern: '[A-Za-z0-9_\\-]{1,30}' });
    const people = h('div', { class: 'people' });
    const preview = h('p', { class: 'muted' });
    const names = [...(v.commentators ?? [])];

    // EOLPC content
    const typeOf = (s: LibrarySource) => s.streamType.toUpperCase();
    const live = lib.sources.filter((s) => s.streamType !== 'clip');
    const clipSources = lib.sources.filter((s) => s.streamType === 'clip');
    const main = h(
      'select',
      { required: true },
      h('option', { value: '' }, '— pick the incoming stream —'),
      ...live
        .filter((s) => s.streamType !== 'html')
        .concat(live.filter((s) => s.streamType === 'html'))
        .map((s) => h('option', { value: s.id, selected: content.sources[0] === s.id }, `${s.name} (${typeOf(s)})`)),
    );
    const counter = h('p', { class: 'muted' });
    const update = () => {
      const count = Number(positions.value);
      const lines = lineNames(prefix.value.trim(), count);
      preview.textContent = `Intercom lines: ${lines.join(', ')}`;
      people.replaceChildren(
        ...lines.map((line, i) => {
          const input = h('input', { type: 'text', value: names[i] ?? '', placeholder: line });
          input.addEventListener('input', () => (names[i] = input.value));
          return h('label', {}, `Commentator ${i + 1} (optional)`, input);
        }),
      );
      // The main source cannot also be an extra source.
      extra.inputs.forEach((i) => {
        i.disabled = i.value === main.value;
        if (i.disabled) i.checked = false;
      });
      const used = (main.value ? 1 : 0) + extra.values().length + clips.values().length + count;
      counter.textContent = `Mixer inputs: ${used} of ${MAX_INPUTS} (sources, clips and one guest slot per commentator)`;
      counter.className = used > MAX_INPUTS ? 'error' : 'muted';
      const gfx = graphics.values().length;
      graphics.inputs.forEach((i) => (i.disabled = !i.checked && gfx >= MAX_GRAPHICS));
    };
    const extra = checkList(live, content.sources.slice(1), (s) => `${s.name} (${typeOf(s)})`, () => update());
    const clips = checkList(clipSources, content.clips, (s) => s.name, () => update());
    const graphics = checkList(lib.graphics, content.graphics, (g) => g.name, () => update());
    const pips = h(
      'select',
      {},
      ...Array.from({ length: MAX_PIPS + 1 }, (_, i) => h('option', { value: String(i), selected: (content.pips ?? 0) === i }, String(i))),
    );
    positions.addEventListener('change', update);
    prefix.addEventListener('input', update);
    main.addEventListener('change', update);
    update();

    // ---- Where the program comes from and the commentary goes ----
    let transport: Preset['transport'] = v.transport ?? (eolpcConfigured ? 'openlive' : 'srt');
    // A prepared production keeps its kind: its EOLPC production exists, or does not.
    const fixedTransport = locked;
    const choice = (value: Preset['transport'], label: string, disabled: boolean) => {
      const input = h('input', { type: 'radio', name: 'transport', value, disabled });
      input.checked = transport === value;
      input.addEventListener('change', () => {
        transport = value;
        syncTransport();
      });
      return h('label', { class: `row choice${disabled ? ' disabled' : ''}` }, input, label);
    };
    const transportRow = h(
      'div',
      { class: 'row transport' },
      choice('openlive', 'EOLPC', fixedTransport || !eolpcConfigured),
      choice('srt', 'Local SRT (vMix, OB van, encoder)', fixedTransport),
      choice('webrtc', 'WebRTC gateway (WHIP/WHEP, e.g. from SMPTE 2110)', fixedTransport),
    );

    const srt = v.srt;
    const srtInput = srtFields(srt?.input ?? emptyEndpoint(true), {
      incoming: true,
      title: 'Incoming stream (what the commentators watch and hear)',
      hint: 'E.g. the clean feed or the camera the commentary follows, as a vMix SRT output. Usually caller here and listener in vMix.',
    });
    // Optional second incoming SRT: the production's PGM, small over the incoming stream.
    const pgmOn = h('input', { type: 'checkbox' });
    pgmOn.checked = !!srt?.pgm;
    const srtPgm = srtFields(srt?.pgm ?? { ...emptyEndpoint(), port: srt?.input?.port ? srt.input.port + 1 : 0 }, {
      incoming: false,
      noAudio: true,
      title: 'PGM (the program, shown as picture-in-picture)',
      hint: 'A second SRT output of the production. The commentators see it small over the incoming stream (PiP button or P); it is not heard.',
    });
    const syncPgm = () => {
      srtPgm.el.hidden = !pgmOn.checked;
      srtPgm.el.querySelectorAll('input, select').forEach((el) => ((el as HTMLInputElement).disabled = !pgmOn.checked || transport !== 'srt'));
    };
    pgmOn.addEventListener('change', syncPgm);
    const previewQuality = h(
      'select',
      {},
      h('option', { value: '720p', selected: (srt?.preview ?? '720p') === '720p' }, '720p (recommended)'),
      h('option', { value: '1080p', selected: srt?.preview === '1080p' }, '1080p (needs a stronger computer)'),
      h('option', { value: 'passthrough', selected: srt?.preview === 'passthrough' }, 'As sent: H.264 without B-frames, not re-encoded'),
    );
    const video = h(
      'select',
      {},
      h('option', { value: 'none', selected: (srt?.video ?? 'none') === 'none' }, 'Audio only'),
      h('option', { value: 'webcam', selected: srt?.video === 'webcam' }, 'Webcam (black picture while the camera is off)'),
    );
    const lanWebrtc = h('input', { type: 'checkbox' });
    lanWebrtc.checked = srt?.lanWebrtc === true;
    // One outgoing SRT per position; kept while the number of positions changes.
    const outputValues: SrtEndpoint[] = [...(srt?.outputs ?? [])];
    let outputs: ReturnType<typeof srtFields>[] = [];
    const outputBox = h('div', { class: 'srt-outputs' });
    const buildOutputs = () => {
      outputs.forEach((o, i) => (outputValues[i] = o.read()));
      const count = Number(positions.value);
      const lines = lineNames(prefix.value.trim(), count);
      outputs = lines.map((line, i) => {
        // A new position starts as a copy of the one before, on the next port.
        const prev = outputValues[i - 1];
        const value = outputValues[i] ?? (prev ? { ...prev, port: prev.port ? prev.port + 1 : 0 } : emptyEndpoint());
        outputValues[i] = value;
        return srtFields(value, { incoming: false, title: `Commentary out — ${names[i] || line}` });
      });
      outputBox.replaceChildren(...outputs.map((o) => o.el));
      // Hidden (EOLPC) fields must not block saving.
      if (transport !== 'srt') outputBox.querySelectorAll('input, select').forEach((el) => ((el as HTMLInputElement).disabled = true));
    };
    buildOutputs();
    positions.addEventListener('change', buildOutputs);

    // ---- WebRTC gateway: WHEP in, one WHIP out per position (docs/WEBRTC-GATEWAY.md) ----
    const gw = v.webrtc;
    const gwFields = (value: GatewayEndpoint | null | undefined, title: string, placeholder: string, hint?: string) => {
      const url = h('input', { type: 'url', value: value?.url ?? '', placeholder, required: true, autocomplete: 'off', spellcheck: 'false' });
      const token = h('input', { type: 'text', value: value?.token ?? '', placeholder: 'none', autocomplete: 'off', spellcheck: 'false' });
      const el = h(
        'fieldset',
        { class: 'srt' },
        h('legend', {}, title),
        hint ? h('p', { class: 'muted keys' }, hint) : null,
        h('div', { class: 'two' }, h('label', {}, 'Address', url), h('label', {}, 'Bearer token', token)),
      );
      return { el, read: (): GatewayEndpoint => ({ url: url.value.trim(), token: token.value.trim() }) };
    };
    const gwInput = gwFields(gw?.input, 'Incoming stream (WHEP: what the commentators watch and hear)', 'https://gateway.example.com/whep/program',
      'Set up on the gateway: which 2110 video and audio go into this stream.');
    const gwPgmOn = h('input', { type: 'checkbox' });
    gwPgmOn.checked = !!gw?.pgm;
    const gwPgm = gwFields(gw?.pgm, 'PGM (WHEP, shown as picture-in-picture, not heard)', 'https://gateway.example.com/whep/pgm');
    const syncGwPgm = () => {
      gwPgm.el.hidden = !gwPgmOn.checked;
      gwPgm.el.querySelectorAll('input').forEach((el) => (el.disabled = !gwPgmOn.checked || transport !== 'webrtc'));
    };
    gwPgmOn.addEventListener('change', syncGwPgm);
    const gwVideo = h(
      'select',
      {},
      h('option', { value: 'none', selected: (gw?.video ?? 'none') === 'none' }, 'Audio only'),
      h('option', { value: 'webcam', selected: gw?.video === 'webcam' }, 'Webcam (when the commentator turns it on)'),
    );
    const gwDelay = h('input', { type: 'number', min: '0', max: '4000', value: String(gw?.decoderDelay ?? 0), class: 'ms' });
    const turnUrls = h('input', { type: 'text', value: gw?.turn?.urls ?? '', placeholder: 'turn:turn.example.com:3478', autocomplete: 'off', spellcheck: 'false' });
    const turnUser = h('input', { type: 'text', value: gw?.turn?.username ?? '', autocomplete: 'off', spellcheck: 'false' });
    const turnPass = h('input', { type: 'text', value: gw?.turn?.credential ?? '', autocomplete: 'off', spellcheck: 'false' });
    // One WHIP address per position; a new position copies the previous one with the next number.
    const gwOutputValues: GatewayEndpoint[] = [...(gw?.outputs ?? [])];
    let gwOutputs: ReturnType<typeof gwFields>[] = [];
    const gwOutputBox = h('div', { class: 'srt-outputs' });
    const nextUrl = (url: string) => url.replace(/(\d+)(\/?)$/, (_, n: string, slash: string) => `${Number(n) + 1}${slash}`);
    const buildGwOutputs = () => {
      gwOutputs.forEach((o, i) => (gwOutputValues[i] = o.read()));
      gwOutputs = lineNames(prefix.value.trim(), Number(positions.value)).map((line, i) => {
        const prev = gwOutputValues[i - 1];
        const value = gwOutputValues[i] ?? (prev && nextUrl(prev.url) !== prev.url ? { ...prev, url: nextUrl(prev.url) } : { url: '', token: prev?.token ?? '' });
        gwOutputValues[i] = value;
        return gwFields(value, `Commentary out (WHIP) — ${names[i] || line}`, `https://gateway.example.com/whip/commentary/${i + 1}`);
      });
      gwOutputBox.replaceChildren(...gwOutputs.map((o) => o.el));
      // Hidden fields must not block saving.
      if (transport !== 'webrtc') gwOutputBox.querySelectorAll('input').forEach((el) => (el.disabled = true));
    };
    buildGwOutputs();
    positions.addEventListener('change', buildGwOutputs);

    // ---- New productions, or ones that already exist ----
    const sourceName = (id: string) => lib.sources.find((s) => s.id === id)?.name ?? id;
    const optionList = (value: string, items: [string, string][]) => items.map(([v, label]) => h('option', { value: v, selected: v === value }, label));
    // A prepared production stays with the productions it was set up with.
    const olChoice = h(
      'select',
      { disabled: locked },
      h('option', { value: '' }, 'Create a new one with this name'),
      ...existing.openLive.map((x) => h('option', { value: olId(x), selected: olId(x) === v.openLive?.productionId }, `${x.name} (${x.status})`)),
    );
    if (v.openLive?.productionId && olChoice.value !== v.openLive.productionId) {
      olChoice.append(h('option', { value: v.openLive.productionId, selected: true }, `${v.openLive.productionId} (not found in EOLPC)`));
    }
    // The intercom production can be switched after setup too (the server releases the old one).
    const icChoice = h(
      'select',
      {},
      h('option', { value: '' }, locked && !v.intercom?.productionId ? 'The one created for this production' : 'Create a new one with this name'),
      ...existing.intercom.map((x) => h('option', { value: x.productionId, selected: x.productionId === v.intercom?.productionId }, `${x.name} (${x.lines?.length ?? 0} lines)`)),
    );
    if (v.intercom?.productionId && icChoice.value !== v.intercom.productionId) {
      icChoice.append(h('option', { value: v.intercom.productionId, selected: true }, `${v.intercom.productionId} (not found in Open Intercom)`));
    }
    const program = h('select', {});
    let programSaved = v.openLive?.programInput ?? '';
    const slotValues = [...(v.openLive?.slots ?? [])];
    const lineValues = [...(v.intercom?.lines ?? [])];
    let slotSelects: HTMLSelectElement[] = [];
    let lineSelects: HTMLSelectElement[] = [];
    const slotBox = h('div', { class: 'two picks' });
    const lineBox = h('div', { class: 'two picks' });
    const olNote = h('p', { class: 'muted keys' });
    const olPicked = () => existing.openLive.find((x) => olId(x) === olChoice.value);
    const icPicked = () => existing.intercom.find((x) => x.productionId === icChoice.value);
    const label = (i: number) => names[i] || lineNames(prefix.value.trim(), i + 1)[i];

    /** Program input and a guest slot per position, from the picked EOLPC production. */
    const buildEolpcPicks = () => {
      slotSelects.forEach((s, i) => (slotValues[i] = s.value));
      const prod = olPicked();
      const sources = [...(prod?.sources ?? [])].sort((a, b) => inputNumber(a.mixerInput) - inputNumber(b.mixerInput));
      // Guest slots numbered from the top input down, like Studio's "Guest Slots".
      const slots = sources.filter((s) => s.returnFeed).reverse();
      // Only live sources can be the program: no clips, HTML graphics or guest slots. (Without the
      // library there is no telling, so every input is offered.)
      const isLive = (id: string) => {
        const s = lib.sources.find((x) => x.id === id);
        return !lib.sources.length || (!!s && s.streamType !== 'clip' && s.streamType !== 'html');
      };
      const inputs = sources.filter((s) => !s.returnFeed && (isLive(s.sourceId) || s.mixerInput === programSaved));
      const programValue = program.value || programSaved || inputs[0]?.mixerInput || '';
      program.replaceChildren(
        h('option', { value: '' }, inputs.length ? '— pick the source —' : '— no live sources in this production —'),
        ...optionList(programValue, inputs.map((s) => [s.mixerInput, sourceName(s.sourceId)])),
      );
      const count = Number(positions.value);
      slotSelects = Array.from({ length: count }, (_, i) => {
        // By default each position takes the next free existing slot, then a new one.
        const taken = slotValues.slice(0, i);
        const value = slotValues[i] ?? slots.find((s) => !taken.includes(s.mixerInput))?.mixerInput ?? 'new';
        slotValues[i] = value;
        const select = h(
          'select',
          {},
          ...optionList(value, [
            ...slots.map((s, n): [string, string] => [s.mixerInput, `Existing guest ${n + 1}`]),
            ['new', 'Add a new guest slot'],
          ]),
        );
        select.addEventListener('change', () => (slotValues[i] = select.value));
        return select;
      });
      slotBox.replaceChildren(...slotSelects.map((s, i) => h('label', {}, `Guest slot for ${label(i)}`, s)));
      olNote.textContent =
        prod && (prod.status === 'active' || prod.status === 'activating')
          ? `"${prod.name}" is running: new guest slots can only be added while it is stopped.`
          : 'Its sources, graphics and layouts stay as they are. Guest slots added here are removed again when this production is deleted; nothing else is.';
    };

    /** A line per position, from the picked intercom production. */
    const buildIntercomPicks = () => {
      lineSelects.forEach((s, i) => (lineValues[i] = s.value));
      const lines = icPicked()?.lines ?? [];
      const count = Number(positions.value);
      const newNames = lineNames(prefix.value.trim(), count);
      lineSelects = newNames.map((newName, i) => {
        const value = lineValues[i] ?? lines.find((l) => l.name === newName)?.id ?? 'new';
        lineValues[i] = value;
        const select = h(
          'select',
          {},
          ...optionList(value, [...lines.map((l): [string, string] => [String(l.id), l.name]), ['new', `New line: ${newName}`]]),
        );
        select.addEventListener('change', () => (lineValues[i] = select.value));
        return select;
      });
      lineBox.replaceChildren(...lineSelects.map((s, i) => h('label', {}, `Line for ${label(i)}`, s)));
    };

    const olExisting = h(
      'div',
      {},
      h('label', {}, 'Incoming stream (what the commentators watch and hear; a live source)', program),
      slotBox,
      olNote,
    );
    const olNew = h(
      'div',
      {},
      h('label', {}, 'Incoming stream (what the commentators watch and hear)', main),
      h('fieldset', {}, h('legend', {}, 'More sources'), extra.box),
      h('fieldset', {}, h('legend', {}, 'Clips'), clips.box),
      h('fieldset', {}, h('legend', {}, `Graphics on DSK (up to ${MAX_GRAPHICS})`), graphics.box),
      h('label', {}, 'Picture-in-picture count (layouts are set in Studio)', pips),
      counter,
    );
    const icExisting = h(
      'div',
      {},
      lineBox,
      h('p', { class: 'muted keys' }, 'Commentators on a shared line hear everyone on it. New lines are removed again when this production is deleted; nothing else is.'),
    );
    const syncPicks = () => {
      const olUsed = !!olChoice.value;
      olExisting.hidden = !olUsed;
      olNew.hidden = olUsed;
      main.required = transport === 'openlive' && !olUsed;
      program.required = transport === 'openlive' && olUsed;
      icExisting.hidden = !icChoice.value;
      preview.hidden = !!icChoice.value;
      buildEolpcPicks();
      buildIntercomPicks();
    };
    olChoice.addEventListener('change', () => {
      program.value = '';
      programSaved = '';
      slotSelects = [];
      slotValues.length = 0;
      syncPicks();
    });
    const icSwitchNote = h('p', { class: 'muted keys', hidden: true });
    icChoice.addEventListener('change', () => {
      lineSelects = [];
      lineValues.length = 0;
      syncPicks();
      icSwitchNote.hidden = !locked || icChoice.value === (v.intercom?.productionId ?? '');
      icSwitchNote.textContent = `Saving switches the intercom production: ${
        v.intercom?.productionId ? 'lines added to the old one are removed' : 'the one created for this production is deleted'
      }, and commentator links made so far stop working. Make new links afterwards.`;
    });
    positions.addEventListener('change', syncPicks);
    prefix.addEventListener('input', syncPicks);

    const eolpcSection = h(
      'div',
      { class: 'transport-section' },
      libError ? h('p', { class: 'error' }, `EOLPC sources and graphics could not be loaded: ${libError}`) : '',
      h('label', {}, 'EOLPC production', olChoice),
      olExisting,
      olNew,
      h('label', { class: 'row' }, sourcePreview, 'Send the incoming stream to the commentators undelayed (commentator preview), with the PGM as picture-in-picture'),
      h(
        'p',
        { class: 'muted keys' },
        'As with Local SRT: the commentators always see and hear that one input, before any delay set on it in Studio, and the PGM small. EOLPC makes this picture at the next start (one more encode). SRT, EFP and clip sources only; needs EOLPC v0.8.0. Changed while EOLPC is running, it takes effect after Stop and saving again. Off: the commentators see and hear the PGM.',
      ),
    );
    const intercomSection = h(
      'div',
      {},
      h('h3', {}, 'Intercom'),
      h('label', {}, 'Open Intercom production', icChoice),
      icSwitchNote,
      icExisting,
    );
    const srtSection = h(
      'div',
      { class: 'transport-section' },
      h(
        'p',
        { class: 'muted' },
        'Each commentator runs Local commentary on their computer: it receives the program over SRT and sends their commentary back over SRT. Intercom works as with EOLPC.',
      ),
      srtInput.el,
      h('label', { class: 'row' }, pgmOn, 'Also receive the PGM (shown as picture-in-picture over the incoming stream)'),
      srtPgm.el,
      h('div', { class: 'two' }, h('label', {}, 'Picture for the commentators', previewQuality), h('label', {}, 'Commentator video to the production', video)),
      outputBox,
      h(
        'label',
        { class: 'row' },
        lanWebrtc,
        'Also offer the commentary as WebRTC on the commentator’s local network (e.g. for an OBS Browser Source; nearly instant, same network only). The address appears here once the commentator joins.',
      ),
    );
    const gwSection = h(
      'div',
      { class: 'transport-section' },
      h(
        'p',
        { class: 'muted' },
        'The commentator pages connect straight to the gateway: nothing to install. The gateway needs https, CORS for this site and an address the commentators can reach (docs/WEBRTC-GATEWAY.md). Intercom works as with EOLPC.',
      ),
      gwInput.el,
      h('label', { class: 'row' }, gwPgmOn, 'Also receive the PGM (shown as picture-in-picture over the incoming stream)'),
      gwPgm.el,
      h('div', { class: 'two' }, h('label', {}, 'Commentator video to the production', gwVideo), h('label', {}, 'Decoder delay (ms, extra buffer on the incoming stream)', gwDelay)),
      gwOutputBox,
      h(
        'details',
        { class: 'srt-advanced', open: !!gw?.turn },
        h('summary', {}, 'TURN server (for commentators on networks that block the gateway)'),
        h('div', { class: 'srt-grid' }, h('label', {}, 'TURN address', turnUrls), h('label', {}, 'Username', turnUser), h('label', {}, 'Password', turnPass)),
      ),
    );
    const prepareLabel = h('span');
    const activateRow = h(
      'div',
      { class: 'row activate' },
      h('label', { class: 'row' }, autoActivate, 'Start in EOLPC automatically'),
      activateMinutes,
      h('span', { class: 'muted' }, 'minutes before the broadcast.'),
    );
    const syncTransport = () => {
      const isSrt = transport === 'srt';
      const isGw = transport === 'webrtc';
      eolpcSection.hidden = isSrt || isGw;
      srtSection.hidden = !isSrt;
      gwSection.hidden = !isGw;
      activateRow.hidden = isSrt || isGw;
      syncPicks();
      prepareLabel.textContent = isSrt || isGw ? 'Create in Open Intercom (hours before)' : 'Create in EOLPC and Intercom (hours before)';
      // Hidden fields must not block saving.
      srtSection.querySelectorAll('input, select').forEach((el) => ((el as HTMLInputElement).disabled = !isSrt));
      gwSection.querySelectorAll('input, select').forEach((el) => ((el as HTMLInputElement).disabled = !isGw));
      syncPgm();
      syncGwPgm();
    };
    syncTransport();

    const save = h('button', { type: 'submit', class: 'primary' }, p ? 'Save' : 'Add');
    const cancel = h('button', { type: 'button' }, 'Cancel');
    cancel.addEventListener('click', () => {
      editing = null;
      msg.textContent = '';
      render();
    });

    const el = h(
      'form',
      { class: 'preset-form' },
      h('h3', {}, p ? `Edit ${p.name}` : 'New production'),
      h('label', {}, 'Name (letters, digits and _; also the name of what is created new in EOLPC and Open Intercom)', name),
      locked ? h('p', { class: 'muted' }, 'Already created in EOLPC and Open Intercom, so it cannot be renamed. Duplicate it to make another one.') : '',
      h(
        'div',
        { class: 'two' },
        h('label', {}, 'Broadcast starts', h('span', { class: 'row start' }, startDate, startTime, nowBtn)),
        h('label', {}, prepareLabel, prepareHours),
      ),
      h(
        'div',
        { class: 'two' },
        h('label', {}, 'Broadcast ends (optional)', h('span', { class: 'row start' }, endDate, endTime)),
        h('p', { class: 'muted keys' }, 'At the end the production is stopped: EOLPC is stopped and the commentators are sent out of the desk. Leave the time empty to stop it by hand.'),
      ),
      zone,
      activateRow,
      h('div', { class: 'two' }, h('label', {}, 'Commentator positions', positions), h('label', {}, 'Intercom line prefix', prefix)),
      preview,
      people,
      h('h3', {}, 'Program and commentary'),
      transportRow,
      fixedTransport ? h('p', { class: 'muted keys' }, 'A prepared production cannot switch between EOLPC, Local SRT and WebRTC gateway. Duplicate it to make another kind.') : '',
      eolpcSection,
      srtSection,
      gwSection,
      intercomSection,
      locked && transport === 'openlive' ? h('p', { class: 'muted keys' }, 'A prepared production keeps its EOLPC production. Duplicate it to use another one.') : '',
      ...existing.errors.map((e) => h('p', { class: 'error' }, e)),
      p?.status === 'prepared'
        ? h('p', { class: 'muted' }, transport !== 'openlive' ? 'Saving runs the setup again: missing intercom lines are added.' : 'Saving runs the setup again: anything added is created. Nothing is removed from EOLPC.')
        : '',
      h('div', { class: 'row' }, save, cancel),
    );
    el.addEventListener('submit', async (e) => {
      e.preventDefault();
      const startsAt = readStart();
      if (!startsAt) return fail(new Error('Broadcast start: pick a date and type the time as HH:MM, e.g. 18:00.'));
      const endsAt = readEnd();
      if (endsAt === undefined) return fail(new Error('Broadcast end: type the time as HH:MM, e.g. 20:00, or leave it empty.'));
      const body = {
        name: name.value.trim(),
        startsAt: startsAt.toISOString(),
        endsAt: endsAt?.toISOString() ?? null,
        prepareHours: Number(prepareHours.value),
        autoActivate: autoActivate.checked,
        sourcePreview: transport === 'openlive' && sourcePreview.checked,
        activateMinutes: Number(activateMinutes.value),
        positions: Number(positions.value),
        linePrefix: prefix.value.trim(),
        commentators: names.slice(0, Number(positions.value)),
        transport,
        intercom: icChoice.value ? { productionId: icChoice.value, lines: lineSelects.map((s) => s.value) } : { productionId: null, lines: [] },
        openLive:
          transport === 'openlive' && olChoice.value
            ? { productionId: olChoice.value, programInput: program.value, slots: slotSelects.map((s) => s.value) }
            : null,
        ...(transport === 'srt'
          ? {
              srt: {
                input: srtInput.read(),
                pgm: pgmOn.checked ? srtPgm.read() : null,
                outputs: outputs.map((o) => o.read()),
                preview: previewQuality.value,
                video: video.value,
                lanWebrtc: lanWebrtc.checked,
              },
            }
          : transport === 'webrtc'
            ? {
                webrtc: {
                  input: gwInput.read(),
                  pgm: gwPgmOn.checked ? gwPgm.read() : null,
                  outputs: gwOutputs.map((o) => o.read()),
                  video: gwVideo.value,
                  decoderDelay: Number(gwDelay.value) || 0,
                  turn: turnUrls.value.trim() ? { urls: turnUrls.value.trim(), username: turnUser.value, credential: turnPass.value } : null,
                },
              }
          : {
              content: {
                sources: [main.value, ...extra.values()].filter(Boolean),
                clips: clips.values(),
                graphics: graphics.values(),
                pips: Number(pips.value),
              },
            }),
        rev: p?.rev,
      };
      save.disabled = true;
      try {
        const saved = (p
          ? await call('PUT', `/producer-api/productions/${encodeURIComponent(p.id)}`, body)
          : await call('POST', '/producer-api/productions', body)) as Preset;
        editing = null;
        msg.textContent = '';
        if (!p) openId = saved.id;
        store.set('openProduction', openId);
        await refresh();
      } catch (err) {
        save.disabled = false;
        fail(err);
      }
    });
    return el;
  }

  function render() {
    if (editing) return;
    if (view === 'manage') renderManager();
    else renderPicker();
  }

  return { refresh };
}
