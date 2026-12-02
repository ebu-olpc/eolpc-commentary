// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * The commentator's Audio popup: their level sliders, which sound device the
 * page found, and its profile (devices.ts). The producer's Control changes the
 * same levels; the sliders follow either way.
 */
import { describeProfile, KIND_NAMES, profileFor, type DeviceKind } from './devices';
import type { AudioState } from './audio-engine';
import { SWITCH_KEYS, type Levels, type SwitchKey } from './levels';
import { h } from './util';

const SWITCH_LABELS: Record<SwitchKey, string> = {
  airLimiter: 'Limiter on air (catches shouts before they distort)',
  airLowCut: 'Low cut on air (80 Hz: rumble, handling noise, wind)',
};

/** The air feed's switches as tickboxes; `sync` follows changes made elsewhere (the producer). */
export function airSwitches(set: (patch: Levels) => void): { el: HTMLElement; sync: (s: AudioState) => void } {
  const boxes = SWITCH_KEYS.map((key) => {
    const input = h('input', { type: 'checkbox', checked: true });
    input.addEventListener('change', () => set({ [key]: input.checked }));
    return { key, input, el: h('label', { class: 'row' }, input, SWITCH_LABELS[key]) };
  });
  return {
    el: h('div', { class: 'air-switches' }, ...boxes.map((b) => b.el)),
    sync: (s) => boxes.forEach((b) => (b.input.checked = s[b.key] ?? true)),
  };
}

export interface AudioPanelOptions {
  /** "Audio" or "Audio · Anna". */
  title: string;
  sliders: HTMLElement[];
  devices: () => { kind: DeviceKind; mic: string; headphones: string };
  duo: boolean;
  partner?: string;
  /** Applies a profile's levels (and saves them). */
  apply: (levels: Levels) => void;
}

export function audioPanel(o: AudioPanelOptions): { button: HTMLButtonElement; dialog: HTMLDialogElement } {
  const button = h('button', { type: 'button', class: 'audio-btn' }, 'Audio');
  const close = h('button', { type: 'button' }, 'Close');
  const deviceLine = h('p', { class: 'muted keys' });
  const reapply = h('button', { type: 'button' }, 'Reset levels for this device');
  const note = h('p', { class: 'muted keys' });
  const dialog = h(
    'dialog',
    { class: 'audio-dialog' },
    // The dialog itself has no padding, so a click on it (not on this) is the backdrop.
    h(
      'div',
      { class: 'audio-inner' },
      h('div', { class: 'card-head' }, h('h2', {}, o.title), close),
      deviceLine,
      h('div', { class: 'levels' }, ...o.sliders),
      note,
      reapply,
    ),
  ) as HTMLDialogElement;
  const refresh = () => {
    const d = o.devices();
    deviceLine.textContent = `${KIND_NAMES[d.kind]} · Microphone: ${d.mic || 'default'} · Headphones: ${d.headphones || 'default'}`;
    note.textContent =
      d.kind === 'other'
        ? `Sidetone${o.duo ? ` and hearing ${o.partner ?? 'your partner'}` : ''} come from this page.`
        : `The ${KIND_NAMES[d.kind]} makes sidetone${o.duo ? ` and hearing ${o.partner ?? 'your partner'}` : ''} in its own headphone mix: keep them at zero here.`;
    reapply.title = `Sets ${describeProfile(profileFor(d.kind, o.duo), o.partner)}`;
  };
  button.addEventListener('click', () => {
    refresh();
    dialog.showModal();
  });
  close.addEventListener('click', () => dialog.close());
  // A click on the backdrop closes it too.
  dialog.addEventListener('click', (e) => e.target === dialog && dialog.close());
  reapply.addEventListener('click', () => o.apply(profileFor(o.devices().kind, o.duo)));
  return { button, dialog };
}
