// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * The producer's Control (docs/CONTROL-DESIGN.md): every commentator of a
 * running production with their state, devices, meters and levels. The
 * producer can change the levels, take a commentator off air and hold their
 * cough; never put them on air. Live over /control (server/index.mjs).
 */
import { slider } from './desk-ui';
import { KIND_NAMES, type DeviceKind } from './devices';
import { describeLink, worstGrade, type Health } from './health';
import { SWITCH_KEYS, type LevelKey, type Levels } from './levels';
import type { Preset } from './productions';
import { h } from './util';

interface DeskInfo {
  name?: string;
  kind?: DeviceKind;
  mic?: string;
  headphones?: string;
  duo?: boolean;
  partner?: string;
}
interface DeskState {
  mode?: string;
  onAir?: boolean;
  cough?: boolean;
  intercom?: boolean;
  program?: string;
}
interface Desk {
  state?: DeskState;
  levels?: Levels;
  info?: DeskInfo;
}

/** Sliders: [label, min, max, step]; "Hear <partner>" only at a desk for two. */
const LEVELS: [LevelKey, string, number, number, number][] = [
  ['micLevel', 'Microphone', 0, 2, 0.01],
  ['programReturnLevel', 'Program in headphones', 0, 2, 0.01],
  ['intercomReturnLevel', 'Intercom in headphones', 0, 2, 0.01],
  ['sidetoneLevel', 'Own mic (sidetone)', 0, 1, 0.01],
  ['otherLevel', 'Hear partner', 0, 1, 0.01],
  ['duckDb', 'Program duck during intercom (dB)', -40, 0, 1],
];
/** The send rate while a slider is dragged. */
const SEND_MS = 80;
/** A watched page reports 4 times a second (meters); this long without any report is shown. */
const STALE_S = 6;

/** Opens the Control view over the producer page; closing it ends the watch. */
export function openControl(p: Preset, producerKey: string): void {
  const close = h('button', { type: 'button' }, 'Close');
  const status = h('p', { class: 'muted' }, 'Connecting…');
  const grid = h('div', { class: 'control-grid' });
  const overlay = h(
    'div',
    { class: 'control-overlay', role: 'dialog', 'aria-label': `Control ${p.name}` },
    h(
      'section',
      { class: 'card control' },
      h('div', { class: 'card-head' }, h('h2', {}, `Control · ${p.name}`), close),
      h('p', { class: 'muted' }, 'Changes reach the commentator at once, and they are told. You can take a commentator off air or hold their cough, never put them on air.'),
      status,
      grid,
    ),
  );
  document.body.append(overlay);

  const desks = new Map<string, Desk>();
  const cards = new Map<string, ReturnType<typeof deskCard>>();
  const positions = () => [...new Set([...(p.prepared?.positions.map((x) => x.label) ?? []), ...desks.keys()])];

  let ws: WebSocket | null = null;
  let closed = false;
  let retry: number | undefined;
  const send = (msg: unknown) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));

  const render = () => {
    for (const pos of positions()) {
      let card = cards.get(pos);
      if (!card) {
        card = deskCard(pos, send);
        cards.set(pos, card);
        grid.append(card.el);
      }
      card.update(desks.get(pos));
    }
  };
  render();

  const open = () => {
    const url = new URL('/control', window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('production', p.id);
    if (producerKey) url.searchParams.set('key', producerKey);
    ws = new WebSocket(url);
    ws.onopen = () => {
      status.textContent = 'Live.';
      status.className = 'ok';
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.type === 'snapshot') {
        desks.clear();
        for (const [pos, d] of Object.entries(msg.desks as Record<string, Desk>)) desks.set(pos, d);
      } else if (msg.type === 'gone') {
        desks.delete(msg.position);
      } else if (msg.type === 'meters') {
        cards.get(msg.position)?.meters(msg.meters);
        return;
      } else if (msg.type === 'health') {
        cards.get(msg.position)?.health(msg.health);
        return;
      } else if (['state', 'levels', 'info'].includes(msg.type)) {
        const d = desks.get(msg.position) ?? {};
        (d as Record<string, unknown>)[msg.type] = msg[msg.type];
        desks.set(msg.position, d);
      }
      render();
    };
    ws.onclose = () => {
      if (closed) return;
      status.textContent = 'Connection lost; trying again…';
      status.className = 'error';
      retry = window.setTimeout(open, 2000);
    };
  };
  open();

  // A connected page that stops reporting (asleep, frozen, or its network gone) shows it.
  const staleTimer = window.setInterval(() => cards.forEach((c) => c.tick(Date.now())), 1000);

  const shut = () => {
    closed = true;
    window.clearTimeout(retry);
    window.clearInterval(staleTimer);
    ws?.close();
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && shut();
  close.addEventListener('click', shut);
  document.addEventListener('keydown', onKey);
}

/** One commentator's card. */
function deskCard(position: string, send: (msg: unknown) => void) {
  const title = h('h3', {}, position);
  const badge = h('span', { class: 'state-badge off' }, 'not connected');
  const devices = h('p', { class: 'muted control-devices' });
  const meterBars = { mic: meterBar('Microphone'), program: meterBar('Program heard'), intercom: meterBar('Intercom heard') };
  const offAir = h('button', { type: 'button', class: 'danger' }, 'Take off air');
  const cough = h('button', { type: 'button' }, 'Cough (hold)');
  offAir.addEventListener('click', () => send({ type: 'command', position, command: 'mode/off' }));
  // Held: cut while the button is down, back when it is let go (or the pointer leaves it).
  let coughing = false;
  const coughUp = () => {
    if (!coughing) return;
    coughing = false;
    cough.classList.remove('active');
    send({ type: 'command', position, command: 'cough/up' });
  };
  cough.addEventListener('pointerdown', (e) => {
    cough.setPointerCapture(e.pointerId);
    coughing = true;
    cough.classList.add('active');
    send({ type: 'command', position, command: 'cough/down' });
  });
  cough.addEventListener('pointerup', coughUp);
  cough.addEventListener('pointercancel', coughUp);
  cough.addEventListener('lostpointercapture', coughUp);

  const sliders = new Map<LevelKey, ReturnType<typeof slider>>();
  const values = new Map<LevelKey, HTMLElement>();
  const show = (key: LevelKey, v: number) => (values.get(key)!.textContent = key === 'duckDb' ? `${Math.round(v)} dB` : `${Math.round(v * 100)} %`);
  let lastSent = 0;
  let pending: number | undefined;
  for (const [key, label, min, max, step] of LEVELS) {
    const sl = slider(label, min, max, step, key === 'duckDb' ? -15 : key === 'otherLevel' || key === 'sidetoneLevel' ? 0 : 1, (v) => {
      show(key, v);
      // Throttled while dragging; the last value always goes.
      window.clearTimeout(pending);
      const go = () => {
        lastSent = Date.now();
        send({ type: 'set', position, patch: { [key]: v } });
      };
      if (Date.now() - lastSent >= SEND_MS) go();
      else pending = window.setTimeout(go, SEND_MS);
    });
    // The value next to the name: "Microphone 50 %".
    const value = h('span', { class: 'muted control-value' });
    sl.insertBefore(value, sl.input);
    values.set(key, value);
    show(key, Number(sl.input.value));
    sliders.set(key, sl);
  }
  const levels = h('div', { class: 'levels' }, ...sliders.values());
  // The air feed's limiter and low cut (on unless switched off), and how hard the limiter works.
  const switches = SWITCH_KEYS.map((key) => {
    const input = h('input', { type: 'checkbox', checked: true });
    input.addEventListener('change', () => send({ type: 'set', position, patch: { [key]: input.checked } }));
    return { key, input, el: h('label', { class: 'row' }, input, key === 'airLimiter' ? 'Limiter on air' : 'Low cut on air (80 Hz)') };
  });
  const limiting = h('p', { class: 'muted keys control-limiting' }, 'Limiter: —');
  // Connection health: one row per connection, and the worst grade next to the state badge.
  const healthDot = h('span', { class: 'health-dot off', title: 'Connections: no report yet' });
  const linkList = h('ul', { class: 'control-links' }, h('li', { class: 'muted' }, 'Connections: measuring…'));
  const staleNote = h('p', { class: 'error keys', hidden: true });
  let lastHeard = 0;
  let isConnected = false;
  const el = h(
    'article',
    { class: 'control-desk' },
    h('div', { class: 'control-head' }, title, h('span', { class: 'row' }, healthDot, badge)),
    devices,
    staleNote,
    h('details', { class: 'control-health' }, h('summary', {}, 'Connections'), linkList),
    h('div', { class: 'control-meters' }, ...Object.values(meterBars).map((m) => m.el)),
    limiting,
    levels,
    h('div', { class: 'row' }, ...switches.map((s) => s.el)),
    h('div', { class: 'row' }, offAir, cough),
  );

  return {
    el,
    update(d: Desk | undefined) {
      const connected = !!d?.state;
      if (connected && !isConnected) lastHeard = Date.now();
      isConnected = connected;
      if (!connected) {
        healthDot.className = 'health-dot off';
        healthDot.title = 'Not at the desk';
        linkList.replaceChildren(h('li', { class: 'muted' }, 'Connections: —'));
        staleNote.hidden = true;
      }
      el.classList.toggle('offline', !connected);
      const s = d?.state ?? {};
      const info = d?.info ?? {};
      title.textContent = info.name ? `${info.name} · ${position}` : position;
      const [text, cls] = !connected
        ? ['not connected', 'off']
        : s.cough
          ? ['COUGH — MIC CUT', 'cough']
          : s.intercom
            ? ['INTERCOM', 'intercom']
            : s.onAir
              ? ['ON AIR', 'talk']
              : ['OFF AIR', 'off'];
      badge.textContent = text;
      badge.className = `state-badge ${cls}`;
      devices.textContent = connected
        ? `${info.kind ? `${KIND_NAMES[info.kind] ?? info.kind} · ` : ''}Microphone: ${info.mic || '?'} · Headphones: ${info.headphones || '?'}${info.duo ? ` · desk for two with ${info.partner ?? 'a partner'}` : ''}`
        : 'Not at the desk.';
      offAir.disabled = !connected || s.mode !== 'talk';
      cough.disabled = !connected;
      sliders.get('otherLevel')!.hidden = !info.duo;
      if (info.partner) sliders.get('otherLevel')!.firstChild!.textContent = `Hear ${info.partner}`;
      for (const [key, sl] of sliders) {
        sl.input.disabled = !connected;
        const v = d?.levels?.[key];
        if (v !== undefined && document.activeElement !== sl.input) {
          sl.input.value = String(v);
          show(key, v);
        }
      }
      for (const s of switches) {
        s.input.disabled = !connected;
        s.input.checked = d?.levels?.[s.key] ?? true;
      }
      if (d?.levels?.airLimiter === false) limiting.textContent = 'Limiter: off';
      if (!connected) {
        Object.values(meterBars).forEach((m) => m.set(-100));
        limiting.textContent = 'Limiter: —';
      }
    },
    health(hl: Health) {
      lastHeard = Date.now();
      const links = hl.links ?? [];
      const worst = worstGrade(links.map((l) => l.grade));
      const problems = links.filter((l) => l.grade === 'bad' || l.grade === 'warn');
      healthDot.className = `health-dot ${worst}`;
      healthDot.title = problems.length ? problems.map((l) => `${l.name}: ${describeLink(l)}`).join('\n') : 'All connections fine';
      linkList.replaceChildren(
        ...links.map((l) => h('li', {}, h('span', { class: `health-dot ${l.grade}` }), h('strong', {}, l.name), h('span', { class: 'muted' }, ` ${describeLink(l)}`))),
        ...(hl.cpu != null ? [h('li', { class: hl.cpu >= 85 ? 'error' : 'muted' }, `Local commentary CPU ${hl.cpu} %`)] : []),
        ...(hl.hidden ? [h('li', { class: 'error' }, 'The page is in a background tab: the browser may slow it down.')] : []),
      );
      // Problems open the list by themselves; the producer can close it again.
      const details = linkList.parentElement as HTMLDetailsElement;
      if (worst === 'bad' && !details.dataset.opened) {
        details.open = true;
        details.dataset.opened = '1';
      }
      if (worst !== 'bad') delete details.dataset.opened;
    },
    tick(now: number) {
      const silent = isConnected && lastHeard ? Math.round((now - lastHeard) / 1000) : 0;
      staleNote.hidden = silent < STALE_S;
      if (!staleNote.hidden) {
        staleNote.textContent = `No reports from this commentator's page for ${silent} s: the computer may be asleep, frozen or off the network.`;
        healthDot.className = 'health-dot bad';
      }
    },
    meters(m: { mic?: number; program?: number; intercom?: number; limit?: number }) {
      lastHeard = Date.now();
      meterBars.mic.set(m.mic ?? -100);
      meterBars.program.set(m.program ?? -100);
      meterBars.intercom.set(m.intercom ?? -100);
      if (!switches[0].input.checked) return;
      const limit = m.limit ?? 0;
      // Under 0.5 dB is not worth showing; over 6 dB the commentator is too loud for the limiter to hide.
      limiting.textContent = limit <= -0.5 ? `Limiter: turning the commentary down ${Math.abs(limit).toFixed(1)} dB` : 'Limiter: on, not working';
      limiting.className = `keys control-limiting ${limit <= -6 ? 'error' : limit <= -0.5 ? 'warn' : 'muted'}`;
    },
  };
}

/** A horizontal peak meter, −60…0 dBFS; red at −3 dBFS and over (close to clipping). */
function meterBar(label: string) {
  const fill = h('div', { class: 'meter-fill' });
  const value = h('span', { class: 'muted' }, '—');
  const el = h('div', { class: 'control-meter' }, h('span', {}, label), h('div', { class: 'meter-track' }, fill), value);
  return {
    el,
    set(db: number) {
      fill.style.width = `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100))}%`;
      fill.classList.toggle('clip', db >= -3);
      value.textContent = db <= -100 ? '—' : `${db} dB`;
    },
  };
}
