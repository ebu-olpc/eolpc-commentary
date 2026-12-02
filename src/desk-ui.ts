// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { peakDb, type AudioEngine } from './audio-engine';
import type { Controls } from './controls';
import type { HelperStats } from './local';
import { h } from './util';

/** Small pieces of the commentary desk, shared by the one- and two-person pages. */

export const chip = (label: string) => h('span', { class: 'chip' }, label);

/** Green (ok), red (bad) or grey (null), with the detail as its tooltip. */
export function setChip(el: HTMLElement, ok: boolean | null, title?: string): void {
  el.className = `chip ${ok === null ? 'off' : ok ? 'ok' : 'bad'}`;
  if (title) el.title = title;
}

export function meter(label: string): { el: HTMLElement; bar: HTMLElement } {
  const bar = h('div', { class: 'meter-fill' });
  const el = h('div', { class: 'meter' }, h('span', {}, label), h('div', { class: 'meter-track' }, bar));
  return { el, bar };
}

/** Mic, program and intercom meters of one engine, drawn every frame until stop(). */
export function meters(engine: AudioEngine): { el: HTMLElement; stop: () => void } {
  const mic = meter('Mic');
  const pgm = meter('Program');
  const ic = meter('Intercom');
  const buf = new Float32Array(1024);
  let frame = 0;
  const draw = () => {
    for (const [m, a] of [
      [mic, engine.micAnalyser],
      [pgm, engine.programAnalyser],
      [ic, engine.intercomAnalyser],
    ] as const) {
      const db = peakDb(a, buf);
      m.bar.style.width = `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100))}%`;
      m.bar.classList.toggle('hot', db > -6);
    }
    frame = requestAnimationFrame(draw);
  };
  frame = requestAnimationFrame(draw);
  return { el: h('div', { class: 'meters' }, mic.el, pgm.el, ic.el), stop: () => cancelAnimationFrame(frame) };
}

export function slider(label: string, min: number, max: number, step: number, value: number, onInput: (v: number) => void): HTMLLabelElement & { input: HTMLInputElement } {
  const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step) });
  input.value = String(value);
  input.addEventListener('input', () => onInput(Number(input.value)));
  return Object.assign(h('label', { class: 'slider' }, label, input), { input });
}

/** A key held on screen: Controls.press on down, release on up (INTERCOM and COUGH act only while held). Mouse, touch and pen. */
export function tapHold(el: HTMLElement, controls: Controls, key: string): void {
  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId);
    controls.press(key);
  });
  const up = () => controls.release(key);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
}

/** A message at the bottom of the page for 6 s. */
export function toaster(): { el: HTMLElement; toast: (msg: string) => void } {
  const el = h('div', { class: 'toast', hidden: true });
  let timer: number | undefined;
  return {
    el,
    toast: (msg) => {
      el.textContent = msg;
      el.hidden = false;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => (el.hidden = true), 6000);
    },
  };
}

/** Local SRT: one SRT process's state for Connection details. */
export function describeProcess(what: string, s: HelperStats['program']): string {
  const input = [s.input?.video && `${s.input.video.codec} ${s.input.video.width}×${s.input.video.height}${s.input.video.fps ? ` ${s.input.video.fps} fps` : ''}`, s.input?.audio && `${s.input.audio.codec} ${s.input.audio.layout}`]
    .filter(Boolean)
    .join(', ');
  return `${what}: ${s.state}${s.error && s.state !== 'running' ? ` (${s.error})` : ''}${input ? `\n  in: ${input}` : ''}${s.fps ? `\n  ${Math.round(s.fps)} fps, speed ${s.speed ?? '?'}×, dropped ${s.dropped ?? 0}, reconnects ${s.restarts}` : ''}`;
}

/** Shown when the producer stops the production; back to the start page after 20 s. */
export function stoppedCard(localCommentary: boolean): HTMLElement {
  const backBtn = h('button', { class: 'primary', type: 'button' }, 'Back to the start page');
  backBtn.addEventListener('click', () => window.location.assign('/producer'));
  window.setTimeout(() => window.location.assign('/producer'), 20_000);
  return h(
    'div',
    { class: 'setup card' },
    h('h1', {}, 'The producer has stopped this production.'),
    h('p', {}, 'Thank you. If it starts again, open the link again to rejoin.'),
    // Local commentary quits by itself half a minute after the last page leaves (helper.mjs).
    localCommentary ? h('p', { class: 'muted' }, 'Local commentary on this computer closes by itself in half a minute.') : '',
    backBtn,
    h('p', { class: 'muted' }, 'Going back to the start page in 20 seconds.'),
  );
}
