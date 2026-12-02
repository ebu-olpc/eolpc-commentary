// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import type { AudioEngine, AudioState } from './audio-engine';
import type { OiLine } from './companion-oi';
import type { Controls } from './controls';
import { webrtcHealth, type LinkHealth } from './health';
import { IntercomSession, LISTENING_SUFFIX, getProduction, type LineInfo } from './intercom';

/**
 * One commentator's intercom: all lines of the production are shown, a session
 * exists only on lines in use. TALK joins a line (as a member, also heard),
 * LISTEN alone joins it as a listener; with both off the page leaves the line.
 * The lines follow the production (polled), own ("home") line first.
 */

/** Most lines shown (keys 1–9). Sessions exist only on lines in use: heartbeats are rate limited. */
export const MAX_LINES = 9;
const LINE_POLL_MS = 5_000;

export interface LineView {
  info: LineInfo;
  session?: IntercomSession;
  /** What the session was joined as: a member (TALK) or a listener (LISTEN only). */
  mode?: 'member' | 'listener';
  /** Joining or leaving right now. */
  busy?: boolean;
  dominant: string | null;
  failed?: boolean;
}

export class IntercomLines {
  readonly lines = new Map<string, LineView>();
  order: string[] = [];
  private stopped = false;
  private pollTimer: number | undefined;
  private unsubscribe: () => void = () => {};

  constructor(
    private readonly o: {
      engine: AudioEngine;
      controls: Controls;
      productionId?: string;
      homeLine: string | null;
      /** Shown to the others on the line ("<name> (listening)" for LISTEN only). */
      name: string;
      toast: (msg: string) => void;
      /** 'keys': redraw the line keys · 'order': lines added, removed or reordered · 'chip': connection state changed. */
      onChange: (what: 'keys' | 'order' | 'chip') => void;
    },
  ) {}

  get homeLine(): string | null {
    return this.o.homeLine;
  }

  label(id: string): string {
    return this.lines.get(id)?.info.name ?? `line ${id}`;
  }

  /** This page's own sessions (not shown as other people on the line). */
  ownSessions(): Set<string | undefined> {
    return new Set([...this.lines.values()].map((l) => l.session?.sessionId).filter(Boolean));
  }

  /** Lines in key order with who speaks, for the Stream Deck. */
  oiLines(others: Set<string | undefined> = this.ownSessions()): OiLine[] {
    return this.order.map((id) => {
      const view = this.lines.get(id);
      const speaking = !!view?.dominant && !!view.info.participants.some((p) => p.isActive && p.endpointId === view.dominant && !others.has(p.sessionId));
      return { id, name: view?.info.name ?? `line ${id}`, speaking };
    });
  }

  /** For the Intercom chip: null = nothing joined. */
  chip(): { ok: boolean | null; title: string } {
    const views = [...this.lines.values()].filter((v) => v.session || v.failed);
    if (!views.length) return { ok: null, title: this.o.homeLine ? 'no line joined' : 'no line in link' };
    const bad = views.some((v) => v.failed);
    return { ok: !bad, title: bad ? 'a line could not be joined' : 'connected' };
  }

  /** Shows the production's lines and keeps following them. Throws when the own line does not exist. */
  async start(): Promise<void> {
    if (!this.o.homeLine || !this.o.productionId) return;
    this.unsubscribe = this.o.engine.onChange(() => this.syncAll());
    try {
      await this.refresh(true);
    } finally {
      this.pollTimer = window.setInterval(() => void this.refresh().catch(() => undefined), LINE_POLL_MS);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    window.clearInterval(this.pollTimer);
    this.unsubscribe();
    await Promise.all([...this.lines.values()].map((l) => l.session?.leave()));
    this.o.engine.clearLines();
  }

  /** One line per row for Connection details. */
  async diagnostics(st: AudioState): Promise<string[]> {
    return Promise.all(
      this.order.map(async (id) => {
        const view = this.lines.get(id);
        if (!view?.session) return `${this.label(id)}: ${view?.busy ? 'connecting…' : view?.failed ? 'could not join' : 'not joined'}`;
        const s = await view.session.stats();
        const heard = st.listenLines.includes(id) || st.talkLines.includes(id) ? 'LISTEN on' : 'LISTEN off';
        return `${this.label(id)}: ${view.mode === 'member' ? 'joined' : 'listening only'}, ${s.state}, ${heard}\n  receiving ${s.streamsIn} voice(s), ${s.packetsIn} packets in · ${s.packetsOut} packets out`;
      }),
    );
  }

  /** The joined lines (and any that failed), for the producer's connection health. */
  async health(): Promise<LinkHealth[]> {
    const out: LinkHealth[] = [];
    for (const id of this.order) {
      const view = this.lines.get(id);
      const name = `Intercom ${this.label(id)}`;
      if (view?.session) out.push(await webrtcHealth(name, view.session.connection, view.mode === 'member' ? 'talk and listen' : 'listening only'));
      else if (view?.failed) out.push({ name, grade: 'bad', state: 'failed', note: 'could not join' });
      else if (view?.busy) out.push({ name, grade: 'warn', state: 'connecting' });
    }
    return out;
  }

  private wanted(id: string, st = this.o.engine.getState()): 'member' | 'listener' | null {
    return st.armedLines.includes(id) || st.talkLines.includes(id) ? 'member' : st.listenLines.includes(id) ? 'listener' : null;
  }

  private async leaveLine(view: LineView): Promise<void> {
    const session = view.session;
    view.session = undefined;
    view.mode = undefined;
    this.o.engine.removeLine(view.info.id);
    await session?.leave();
  }

  private async joinLine(view: LineView, mode: 'member' | 'listener'): Promise<void> {
    const { engine, controls, toast, onChange, productionId, name } = this.o;
    if (!productionId) return;
    const id = view.info.id;
    const session = new IntercomSession(productionId, id, mode === 'member' ? name : `${name}${LISTENING_SUFFIX}`, {
      onTrack: (track) => engine.addLineTrack(id, track),
      onDominantSpeaker: (endpoint) => {
        view.dominant = endpoint;
        onChange('keys');
      },
      onState: (st) => {
        if (view.session !== session) return;
        if (st === 'failed') {
          view.failed = true;
          toast(`Intercom line ${view.info.name}: connection failed. Press TALK or LISTEN to try again.`);
          void this.leaveLine(view).then(() => controls.dropLine(id));
        }
        onChange('chip');
        onChange('keys');
      },
      onLost: () => {
        if (view.session !== session) return;
        view.failed = true;
        toast(`Intercom line ${view.info.name} dropped. Press TALK or LISTEN to join it again.`);
        void this.leaveLine(view).then(() => controls.dropLine(id));
        onChange('chip');
      },
    });
    try {
      await session.join(engine.addLine(id));
      if (this.stopped || !this.lines.has(id)) return void session.leave();
      view.session = session;
      view.mode = mode;
      view.failed = false;
    } catch (err) {
      engine.removeLine(id);
      view.failed = true;
      controls.dropLine(id);
      toast(`Intercom line ${view.info.name}: ${(err as Error).message}`);
    }
  }

  /** Joins, leaves or re-joins a line until its session matches TALK / LISTEN. */
  private async sync(view: LineView): Promise<void> {
    if (view.busy) return;
    view.busy = true;
    this.o.onChange('keys');
    try {
      for (let guard = 0; guard < 3 && !this.stopped; guard++) {
        const want = this.wanted(view.info.id);
        if (want === (view.session ? view.mode : null)) break;
        if (view.session) await this.leaveLine(view);
        if (want) {
          view.failed = false;
          await this.joinLine(view, want);
          if (view.failed) break;
        }
      }
    } finally {
      view.busy = false;
      this.o.onChange('chip');
      this.o.onChange('keys');
    }
  }

  private syncAll(): void {
    this.lines.forEach((view) => void this.sync(view));
  }

  /** Shows the production's lines (own line first) and follows lines added or removed. */
  private async refresh(first = false): Promise<void> {
    const { productionId, homeLine, controls, toast, onChange } = this.o;
    if (!productionId) return;
    const prod = await getProduction(productionId);
    const usable = prod.lines.filter((l) => !l.programOutputLine);
    if (first && !usable.some((l) => l.id === homeLine)) throw new Error(`your intercom line ${homeLine} does not exist`);
    const ordered = [...usable.filter((l) => l.id === homeLine), ...usable.filter((l) => l.id !== homeLine)].slice(0, MAX_LINES);
    const ids = ordered.map((l) => l.id);
    const changed = ids.join() !== this.order.join();
    for (const [id, view] of this.lines) {
      if (ids.includes(id)) continue;
      this.lines.delete(id);
      controls.dropLine(id);
      void this.leaveLine(view);
      toast(`Intercom line ${view.info.name} was removed from the production.`);
    }
    for (const info of ordered) {
      const view = this.lines.get(info.id);
      if (view) view.info = info;
      else this.lines.set(info.id, { info, dominant: null });
    }
    this.order = ids;
    onChange(changed ? 'order' : 'keys');
    this.syncAll();
  }
}
