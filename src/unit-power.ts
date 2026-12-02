// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Restart / Shut down for a commentary unit (unit/rcu-agent.py on 127.0.0.1).
 *
 * The bar stays hidden unless the unit agent answers, so it appears on a unit's
 * screen and nowhere else. Each button asks again before it acts (a second press
 * within a few seconds): a kiosk has no way back from a wrong shut-down.
 * Not for the live desk: only the start page and the setup screens show it.
 */
import { h } from './util';

const AGENT = 'http://127.0.0.1:8920';
const CONFIRM_MS = 5000;

export function unitPowerBar(): HTMLElement {
  const bar = h('div', { class: 'unit-power', hidden: true });
  const name = h('span', { class: 'muted' });
  const note = h('span', { class: 'muted' });
  const button = (label: string, path: string, doing: string) => {
    const b = h('button', { type: 'button', class: 'danger' }, label);
    let armed: number | undefined;
    b.addEventListener('click', async () => {
      if (armed === undefined) {
        b.textContent = `${label}? Press again`;
        armed = window.setTimeout(() => {
          armed = undefined;
          b.textContent = label;
        }, CONFIRM_MS);
        return;
      }
      window.clearTimeout(armed);
      armed = undefined;
      bar.querySelectorAll('button').forEach((x) => (x.disabled = true));
      try {
        const res = await fetch(`${AGENT}${path}`, { method: 'POST' });
        if (!res.ok) throw new Error(`${res.status}`);
        note.textContent = doing;
      } catch (err) {
        note.textContent = `The unit did not take it (${(err as Error).message}).`;
        bar.querySelectorAll('button').forEach((x) => (x.disabled = false));
        b.textContent = label;
      }
    });
    return b;
  };
  bar.append(
    name,
    button('Restart unit', '/power/restart', 'Restarting the unit…'),
    button('Shut down unit', '/power/shutdown', 'Shutting down. Wait until the screen goes dark before switching off the power.'),
    note,
  );
  fetch(`${AGENT}/unit`, { signal: AbortSignal.timeout(2000) })
    .then((res) => (res.ok ? res.json() : null))
    .then((info: { unit?: string } | null) => {
      if (!info) return;
      name.textContent = `Commentary unit ${info.unit ?? ''}`.trim();
      bar.hidden = false;
    })
    .catch(() => undefined);
  return bar;
}
