// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import type { AudioState } from './audio-engine';
import type { Controls } from './controls';
import { LISTENING_SUFFIX } from './intercom';
import type { IntercomLines } from './intercom-lines';
import { h } from './util';

/**
 * The intercom lines as rows: name, who is on the line (🔊 the one speaking),
 * TALK (join / leave; orange, red while talking) and LISTEN (green). Rows are
 * built once per line order and then only updated, so a click is never lost to
 * a re-render.
 */
export function lineKeysView(lines: IntercomLines, controls: Controls): {
  el: HTMLElement;
  build: () => void;
  render: (st: AudioState) => void;
} {
  const el = h('div', { class: 'line-keys' });
  const keyEls = new Map<string, { row: HTMLElement; talk: HTMLButtonElement; listen: HTMLButtonElement; name: HTMLElement; who: HTMLElement }>();

  const build = () => {
    keyEls.clear();
    el.replaceChildren(
      ...lines.order.map((id, i) => {
        const name = h('span', { class: 'line-name' });
        const who = h('span', { class: 'line-who' });
        const talk = h('button', { type: 'button', class: 'line-btn talk' }, 'TALK');
        const listen = h('button', { type: 'button', class: 'line-btn listen' }, 'LISTEN');
        talk.addEventListener('click', () => controls.run(`line/${id}/talk`));
        listen.addEventListener('click', () => controls.run(`line/${id}/listen`));
        const row = h('div', { class: 'line-row' }, h('span', { class: 'line-index' }, String(i + 1)), h('span', { class: 'line-info' }, name, who), talk, listen);
        keyEls.set(id, { row, talk, listen, name, who });
        return row;
      }),
    );
  };

  const render = (st: AudioState) => {
    const homeLine = lines.homeLine;
    if (!homeLine) {
      if (!el.firstChild) {
        el.append(h('p', { class: 'error' }, 'This link has no intercom line, so intercom is off. Ask the producer for a link made from a prepared production.'));
      }
      return;
    }
    const mine = lines.ownSessions();
    for (const id of lines.order) {
      const view = lines.lines.get(id);
      const k = keyEls.get(id);
      if (!view || !k) continue;
      const people = view.info.participants.filter((p) => p.isActive && !mine.has(p.sessionId));
      const speaking = people.find((p) => p.endpointId === view.dominant)?.name;
      const armed = st.armedLines.includes(id);
      const talking = st.talkLines.includes(id);
      const listening = st.listenLines.includes(id);
      k.row.classList.toggle('failed', !!view.failed);
      k.row.classList.toggle('joined', armed);
      k.talk.className = `line-btn talk${talking ? ' talking' : armed ? ' armed' : ''}${view.busy ? ' busy' : ''}`;
      k.talk.setAttribute('aria-pressed', String(armed));
      k.talk.title = armed ? 'Leave this line' : 'Join this line: INTERCOM then talks to it, and you hear it';
      k.listen.className = `line-btn listen${listening ? ' on' : ''}${view.busy && !armed ? ' busy' : ''}`;
      k.listen.setAttribute('aria-pressed', String(listening));
      k.listen.title = listening ? 'Stop hearing this line' : armed ? 'Hear this line again' : 'Hear this line without joining it';
      k.row.title = view.failed ? 'Could not connect to this line; press TALK or LISTEN to try again' : view.busy ? 'Connecting…' : '';
      k.name.replaceChildren(view.info.name, id === homeLine ? h('em', {}, ' your line') : '');
      k.who.replaceChildren(
        ...(people.length
          ? people.flatMap((p, i) => {
              const listener = p.name.endsWith(LISTENING_SUFFIX);
              const label = listener ? p.name.slice(0, -LISTENING_SUFFIX.length) : p.name;
              const span = h('span', { class: listener ? 'listener' : '' }, p.name === speaking ? `🔊 ${label}` : label, listener ? ' (listening)' : '');
              return i ? [', ', span] : [span];
            })
          : ['nobody']),
      );
    }
  };

  return { el, build, render };
}
