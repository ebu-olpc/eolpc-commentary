// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { openControl } from './control';
import { createIntercomProduction, listIntercomProductions, type IntercomProduction } from './intercom';
import {
  activateAt,
  canControl,
  canStop,
  confirmStop,
  formatTime,
  mountProductions,
  prepareAt,
  statusText,
  type ListMeta,
  type Preset,
  type PreparedPosition,
} from './productions';
import { hostOf } from './gateway';
import { describeEndpoint } from './srt-form';
import { unitPowerBar } from './unit-power';
import { h, store } from './util';

/**
 * Producer page: prepares productions and issues commentator links. Each link
 * pairs an EOLPC guest invite (WHIP slot + program-minus return) with an
 * Open Intercom line, plus a commentator token signed by this server (the
 * temporary share credential) and a Companion token for that position.
 * A link for a local SRT production has no invite: the commentator page gets
 * its position's SRT settings from this server and hands them to Local
 * commentary on the commentator's computer. A WebRTC gateway link has none
 * either: the page gets its position's WHIP/WHEP addresses from this server.
 *
 * Access: with producer sign-in configured on the server (OIDC_ISSUER), the
 * producer signs in and a session cookie does the rest. The producer key still
 * works (the emergency key when sign-in is on): it arrives in the URL fragment
 * (/producer#key=…, as logged by the server at start) and is remembered in
 * this browser.
 */

interface OlProduction {
  _id?: string;
  id?: string;
  name: string;
  status: string;
  sources?: { sourceId: string; mixerInput: string; returnFeed?: { synced: string } }[];
}

interface Invite {
  id: string;
  token: string;
  joinUrl: string;
  expiresAt: string;
  mixerInput: string;
}

const COMPANION_COMMANDS = [
  'talk/toggle', 'mode/talk', 'mode/off',
  'talkback/down', 'talkback/up', 'cough/down', 'cough/up', 'state/onAir', 'state',
];

const DAY = 24 * 3_600_000;

function keyFromFragment(): string | null {
  const key = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('key');
  if (key) history.replaceState(null, '', window.location.pathname + window.location.search);
  return key;
}

/** Sign-in error passed back by the server's /auth/callback, removed from the address. */
function loginErrorFromQuery(): string | null {
  const params = new URLSearchParams(window.location.search);
  const error = params.get('login_error');
  if (error) {
    params.delete('login_error');
    const q = params.toString();
    history.replaceState(null, '', window.location.pathname + (q ? `?${q}` : ''));
  }
  return error;
}

export function mountProducer(root: HTMLElement): void {
  const fragmentKey = keyFromFragment();
  if (fragmentKey) store.set('producerKey', fragmentKey);
  const loginError = loginErrorFromQuery();

  const keyInput = h('input', { type: 'password', placeholder: 'Producer key', value: store.get('producerKey', '') });
  const unlockBtn = h('button', { class: 'primary', type: 'button' }, 'Log in');
  const keyPart = h(
    'div',
    { class: 'key-entry' },
    h('p', { class: 'muted' }, 'Open the producer link from the server log, or paste the producer key.'),
    h('label', {}, 'Producer key', keyInput),
    unlockBtn,
  );
  const signInBtn = h('button', { class: 'primary', type: 'button' }, 'Sign in');
  signInBtn.addEventListener('click', () => window.location.assign('/auth/login'));
  const keyCard = h('section', { class: 'card' }, keyPart);

  // Commentators land here too (e.g. a commentary unit's start page): open a link pasted in.
  const linkInput = h('input', { type: 'url', placeholder: `${window.location.origin}/?…#c=…` });
  const linkBtn = h('button', { class: 'primary', type: 'submit' }, 'Open');
  const linkError = h('p', { class: 'error', hidden: true });
  const lastLink = store.get('lastCommentatorLink', '');
  const lastBtn = h('button', { type: 'button', hidden: !lastLink }, 'Open the last link');
  const openLink = (raw: string) => {
    let url: URL | null = null;
    try {
      url = new URL(raw.trim());
    } catch { /* not a URL */ }
    // A commentator link of this server carries its token in the fragment (#c=…).
    if (!url || url.origin !== window.location.origin || !/(^#|&)c=/.test(url.hash)) {
      linkError.textContent = `That is not a commentator link of ${window.location.host}.`;
      linkError.hidden = false;
      return;
    }
    store.set('lastCommentatorLink', url.href);
    window.location.assign(url.href);
  };
  lastBtn.addEventListener('click', () => openLink(lastLink));
  const linkCard = h(
    'form',
    { class: 'card link-entry' },
    h('h2', {}, 'Commentator?'),
    h('p', { class: 'muted' }, 'Paste the commentator link you got from the producer.'),
    h('label', {}, 'Commentator link', linkInput),
    h('div', { class: 'row' }, linkBtn, lastBtn),
    linkError,
  );
  linkCard.addEventListener('submit', (e) => {
    e.preventDefault();
    openLink(linkInput.value);
  });
  const userText = h('span', { class: 'muted' });
  const signOutBtn = h('button', { type: 'button' }, 'Sign out');
  const userBar = h('div', { class: 'user-bar', hidden: true }, userText, signOutBtn);
  let loginEnabled = false;
  const productionCard = h('section', { class: 'card productions' });
  const detailCard = h('section', { class: 'card', hidden: true });
  const msg = h('p', { class: 'muted' });
  const results = h('div', { class: 'results' });

  // Manual mode: any production, guest slot and line.
  const hoursInput = h('input', { type: 'number', min: '1', max: '168', value: '6' });
  const loadBtn = h('button', { type: 'button' }, 'Load productions');
  const olSelect = h('select');
  const slotSelect = h('select');
  const icSelect = h('select');
  const newIcBtn = h('button', { type: 'button' }, 'Create "Commentary" intercom production');
  const nameInput = h('input', { type: 'text', value: 'Commentator 1' });
  const posInput = h('input', { type: 'text', value: 'com1' });
  const createBtn = h('button', { class: 'primary', type: 'button' }, 'Create commentator link');

  const main = h(
    'div',
    { hidden: true, class: 'producer-main' },
    productionCard,
    detailCard,
    results,
    h(
      'details',
      { class: 'card manual' },
      h('summary', {}, 'Manual: any production, slot and line'),
      loadBtn,
      h('label', {}, 'EOLPC production', olSelect),
      h('label', {}, 'Guest slot (WHIP source with a return feed)', slotSelect),
      h('label', {}, 'Intercom production / line', icSelect),
      newIcBtn,
      h('label', {}, 'Commentator name', nameInput),
      h('label', {}, 'Position id (for Companion)', posInput),
      h('label', {}, 'Link valid (hours)', hoursInput),
      createBtn,
    ),
  );

  root.replaceChildren(h('div', { class: 'producer' }, h('h1', {}, 'Commentary — producer'), userBar, keyCard, linkCard, msg, main, unitPowerBar()));

  const key = () => keyInput.value.trim();
  const headers = (): Record<string, string> =>
    key() ? { 'x-producer-key': key(), 'content-type': 'application/json' } : { 'content-type': 'application/json' };
  const fail = (err: unknown) => {
    msg.textContent = (err as Error).message;
    msg.className = 'error';
  };
  const info = (text: string) => {
    msg.textContent = text;
    msg.className = 'muted';
  };

  const lock = () => {
    main.hidden = true;
    userBar.hidden = true;
    keyCard.hidden = false;
    linkCard.hidden = false;
  };
  const productions = mountProductions(productionCard, {
    headers,
    onOpen: renderDetail,
    onControl: (p) => openControl(p, key()),
    onUnauthorized: () => {
      lock();
      fail(new Error(loginEnabled ? 'Your sign-in has ended. Sign in again.' : 'The producer key is no longer accepted.'));
    },
  });

  async function unlock() {
    const res = await fetch('/producer-api/info', { headers: headers() });
    if (res.status === 401) {
      lock();
      if (key()) fail(new Error('Wrong producer key.'));
      return;
    }
    if (!res.ok) return fail(new Error(`Server: HTTP ${res.status}`));
    const { user } = (await res.json()) as { user: string };
    const byKey = user === 'producer key';
    if (byKey) store.set('producerKey', key());
    userText.textContent = byKey ? 'Logged in with the producer key' : `Signed in as ${user}`;
    signOutBtn.textContent = byKey ? 'Log out' : 'Sign out';
    keyCard.hidden = true;
    linkCard.hidden = true;
    userBar.hidden = false;
    main.hidden = false;
    info('');
    await productions.refresh();
  }
  unlockBtn.addEventListener('click', () => void unlock());

  signOutBtn.addEventListener('click', async () => {
    store.set('producerKey', '');
    keyInput.value = '';
    await fetch('/auth/logout', { method: 'POST' }).catch(() => {});
    lock();
    info(loginEnabled ? 'Signed out.' : 'Key forgotten in this browser.');
  });

  // Sign-in, when the server has it, comes first; the key stays as the emergency way in.
  void (async () => {
    const status = (await fetch('/auth/status')
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)) as { enabled: boolean; name: string; user: string | null } | null;
    loginEnabled = !!status?.enabled;
    if (loginEnabled) {
      signInBtn.textContent = status?.name ? `Sign in with ${status.name}` : 'Sign in';
      keyCard.replaceChildren(
        h('p', { class: 'muted' }, 'Sign in to plan productions and create commentator links.'),
        signInBtn,
        h('details', { class: 'emergency' }, h('summary', {}, 'Use the producer key instead'), keyPart),
      );
    }
    if (loginError) fail(new Error(loginError));
    if (status?.user || key()) await unlock();
  })();

  // ---- The opened production ----
  // Rebuilt only when something shown changes, so typed names survive the list polling.
  let shown = '';
  const names = new Map<string, string>();
  let linkHours: HTMLInputElement | undefined;

  function renderDetail(p: Preset | null, meta: ListMeta) {
    const signature = JSON.stringify([
      p,
      meta.preparing.includes(p?.id ?? ''),
      meta.activating.includes(p?.id ?? ''),
      meta.stopping?.includes(p?.id ?? ''),
      meta.onAir[p?.id ?? ''],
      meta.desks?.[p?.id ?? ''],
      meta.openLive?.[p?.id ?? ''],
    ]);
    if (signature === shown) return;
    shown = signature;
    detailCard.hidden = !p;
    if (!p) return detailCard.replaceChildren();

    const st = statusText(p, meta);
    const preparing = meta.preparing.includes(p.id);
    const prepareBtn = h('button', { type: 'button', class: p.status === 'prepared' ? '' : 'primary', disabled: preparing },
      p.status === 'prepared' ? 'Run setup again' : 'Prepare now');
    prepareBtn.addEventListener('click', async () => {
      prepareBtn.disabled = true;
      try {
        const res = await fetch(`/producer-api/productions/${encodeURIComponent(p.id)}/prepare`, { method: 'POST', headers: headers() });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
      } catch (err) {
        fail(err);
      }
      await productions.refresh();
    });

    // Local SRT and WebRTC gateway: no EOLPC production; the program runs when a commentator joins.
    const noEolpc = p.transport !== 'openlive';
    const isGw = p.transport === 'webrtc';
    const activating = meta.activating.includes(p.id);
    const ol = meta.openLive?.[p.id];
    const running = ol?.status === 'active' || ol?.status === 'activating';
    // Without EOLPC it runs when a commentator joins; only a stopped one needs starting again.
    const activateBtn = h(
      'button',
      { type: 'button', disabled: activating || running || p.status !== 'prepared', hidden: noEolpc && !p.stoppedAt },
      running ? 'Running' : noEolpc ? 'Start again' : 'Start now',
    );
    activateBtn.title = p.status !== 'prepared' ? 'Prepare the production first' : noEolpc ? 'Let the commentators join again' : 'Start the EOLPC production now';
    activateBtn.addEventListener('click', async () => {
      const question = noEolpc
        ? `Start "${p.name}" again?\n\nCommentators can then rejoin with their links.`
        : `Start "${p.name}" in EOLPC now?\n\nIt runs (and costs) until it is stopped${p.endsAt && new Date(p.endsAt).getTime() > Date.now() ? ` (automatically at ${formatTime(p.endsAt)})` : ' with Stop'}.`;
      if (!confirm(question)) return;
      activateBtn.disabled = true;
      try {
        const res = await fetch(`/producer-api/productions/${encodeURIComponent(p.id)}/activate`, { method: 'POST', headers: headers() });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
        info(noEolpc ? `"${p.name}" can be joined again.` : `"${p.name}" is starting in EOLPC.`);
      } catch (err) {
        fail(err);
      }
      await productions.refresh();
    });
    const stopBtn = h('button', { type: 'button', class: 'danger', disabled: !canStop(p, meta) }, 'Stop');
    stopBtn.title = 'Stop the production now and send the commentators out of the desk';
    stopBtn.addEventListener('click', async () => {
      stopBtn.disabled = true;
      try {
        if (await confirmStop(p, headers())) info(`"${p.name}" is stopped.`);
      } catch (err) {
        fail(err);
      }
      await productions.refresh();
    });

    const deleteAt = (p.endsAt ?? p.startsAt) ? new Date((p.endsAt ?? p.startsAt)!).getTime() + meta.retentionDays * DAY : null;
    const activation = noEolpc
      ? ''
      : p.activatedAt
        ? ` · started ${formatTime(p.activatedAt)}`
        : p.autoActivate
          ? ` · starts in EOLPC ${formatTime(activateAt(p))}`
          : ' · start it with Start now or in Studio';
    const ending = p.stoppedAt
      ? ` · stopped ${formatTime(p.stoppedAt)}`
      : p.endsAt
        ? ` · stops ${formatTime(p.endsAt)}`
        : ' · stop it with Stop';
    const timeline = h(
      'p',
      { class: 'muted' },
      `Broadcast ${formatTime(p.startsAt)}${p.endsAt ? ` – ${formatTime(p.endsAt)}` : ''} · created in ${noEolpc ? 'Intercom' : 'EOLPC and Intercom'} ${formatTime(prepareAt(p))}${activation}${ending} · deleted ${formatTime(deleteAt)}`,
    );
    const srtInfo =
      p.transport === 'srt' && p.srt
        ? h(
            'p',
            { class: 'muted' },
            `Local SRT · incoming stream: ${describeEndpoint(p.srt.input)}${p.srt.pgm ? ` · PGM: ${describeEndpoint(p.srt.pgm)}` : ''} · ${p.srt.preview} · ${p.srt.video === 'webcam' ? 'webcam' : 'audio only'} out. It runs when a commentator joins: their Local commentary connects to the SRT.`,
          )
        : isGw && p.webrtc
          ? h(
              'p',
              { class: 'muted' },
              `WebRTC gateway · incoming stream: ${hostOf(p.webrtc.input.url)}${p.webrtc.pgm ? ` · PGM: ${hostOf(p.webrtc.pgm.url)}` : ''} · ${p.webrtc.video === 'webcam' ? 'webcam' : 'audio only'} out${p.webrtc.turn ? ' · TURN' : ''}. It runs when a commentator joins: their page connects to the gateway.`,
            )
          : null;
    const children: (Node | string)[] = [
      h('div', { class: 'card-head' }, h('h2', {}, p.name), h('span', { class: `tile-status ${st.cls}` }, st.text)),
      timeline,
    ];
    if (srtInfo) children.push(srtInfo);
    if (p.transport === 'openlive' && p.prepared?.programInput) {
      const text = p.prepared.preview
        ? `incoming stream ${p.prepared.programInput} (undelayed), PGM as picture-in-picture`
        : p.sourcePreview
          ? `incoming stream ${p.prepared.programInput} not available yet, so the commentators see the PGM (see the warnings, or Stop and Save again)`
          : 'the commentators see and hear the PGM (incoming stream off)';
      children.push(h('p', { class: 'muted' }, `${p.openLive?.productionId ? 'Uses an existing EOLPC production · ' : ''}${text}`));
    }
    if (p.status === 'error' && p.error) children.push(h('p', { class: 'error' }, `Setup failed: ${p.error}`));
    if (p.activateError && !p.activatedAt) children.push(h('p', { class: 'error' }, `Start failed: ${p.activateError}`));
    if (p.stopError && !p.stoppedAt) children.push(h('p', { class: 'error' }, `Stop failed: ${p.stopError}. Try Stop again, or stop it in Studio.`));
    for (const w of p.prepared?.warnings ?? []) children.push(h('p', { class: 'error' }, w));

    const r = p.prepared;
    if (p.status === 'prepared' && r) {
      // Links last until well after the broadcast by default.
      const untilEnd = p.endsAt
        ? Math.ceil((new Date(p.endsAt).getTime() - Date.now()) / 3_600_000) + 2
        : p.startsAt ? Math.ceil((new Date(p.startsAt).getTime() - Date.now()) / 3_600_000) + 6 : 6;
      linkHours = h('input', { type: 'number', min: '1', max: '168', value: String(Math.min(168, Math.max(6, untilEnd))) });
      children.push(h('label', {}, 'Links valid (hours)', linkHours));
      for (const pos of r.positions) {
        const nameKey = `${p.id}/${pos.index}`;
        const name = h('input', {
          type: 'text',
          value: names.get(nameKey) ?? (p.commentators[pos.index - 1] || pos.label),
          'aria-label': `Name for ${pos.label}`,
        });
        name.addEventListener('input', () => names.set(nameKey, name.value));
        const linkOpts = () => ({
          preset: p,
          productionId: r.openLiveProductionId ?? '',
          mixerInput: pos.mixerInput ?? '',
          transport: p.transport,
          name: name.value,
          position: pos.label,
          icp: r.intercomProductionId,
          icl: pos.intercomLineId ?? undefined,
          hours: Number(linkHours?.value) || 6,
        });
        const btn = h('button', { class: 'primary', type: 'button' }, 'Create link');
        btn.addEventListener('click', () => void createLink(linkOpts()));
        const openBtn = h('button', { type: 'button', title: 'Open the commentator page for this position in a new tab on this computer' }, 'Open here');
        openBtn.addEventListener('click', () => {
          // Opened during the click, so the popup blocker allows it; filled in once the link exists.
          const tab = window.open('about:blank', '_blank');
          void createLink(linkOpts()).then((url) => {
            if (url && tab) tab.location.href = url;
            else tab?.close();
          });
        });
        const out = p.srt?.outputs[pos.index - 1];
        const gwOut = p.webrtc?.outputs[pos.index - 1];
        const line = pos.lineName && pos.lineName !== pos.label ? ` · line ${pos.lineName}` : '';
        const where = (pos.mixerInput ?? (out ? `SRT out ${describeEndpoint(out)}` : gwOut ? `WHIP ${gwOut.url}` : '')) + line;
        // This position's commentator: on air, program running, joined, or not there.
        const desk = meta.desks?.[p.id];
        const deskState = meta.onAir[p.id]?.includes(pos.label)
          ? { text: 'on air', cls: 'live' }
          : desk?.running.includes(pos.label)
            ? { text: 'running', cls: 'ok' }
            : desk?.connected.includes(pos.label)
              ? { text: isGw ? 'joined, WebRTC connecting' : noEolpc ? 'joined, SRT connecting' : 'joined', cls: 'pending' }
              : { text: 'not joined', cls: '' };
        children.push(
          h(
            'div',
            { class: 'row position' },
            h('strong', {}, pos.label),
            h('span', { class: `tile-status ${deskState.cls}` }, deskState.text),
            h('span', { class: 'muted' }, where),
            name,
            btn,
            openBtn,
          ),
        );
        // The commentary as WebRTC on the commentator's network, once their Local commentary offers it.
        const webrtc = desk?.webrtc?.[pos.label] ?? [];
        if (webrtc.length) {
          children.push(
            h(
              'div',
              { class: 'webrtc-urls' },
              h('span', { class: 'muted keys' }, `${pos.label} as WebRTC (in the commentator’s network; OBS Browser Source):`),
              ...webrtc.map((url) => {
                const copy = h('button', { type: 'button' }, 'Copy');
                copy.addEventListener('click', () => void navigator.clipboard.writeText(url).then(() => (copy.textContent = 'Copied')));
                return h('div', { class: 'row' }, h('code', {}, url), copy);
              }),
            ),
          );
        } else if (p.srt?.lanWebrtc && desk?.connected.includes(pos.label)) {
          children.push(h('p', { class: 'muted keys' }, `${pos.label}: WebRTC address appears once their Local commentary is running.`));
        }
      }
      // Two commentators at one computer (a commentary unit): one link, a desk for two.
      if (r.positions.length >= 2) {
        const pickers = [0, 1].map((k) =>
          h('select', { 'aria-label': `Commentator ${k + 1} at the desk` }, ...r.positions.map((pos, i) => h('option', { value: String(i), selected: i === k }, pos.label))),
        );
        const duoOpts = () => {
          const picks = pickers.map((s) => r.positions[Number(s.value)]);
          return { preset: p, picks, names: picks.map((pos) => names.get(`${p.id}/${pos.index}`) ?? (p.commentators[pos.index - 1] || pos.label)), hours: Number(linkHours?.value) || 6 };
        };
        const duoBtn = h('button', { class: 'primary', type: 'button' }, 'Create desk link');
        duoBtn.addEventListener('click', () => void createDuoLink(duoOpts()));
        const duoOpen = h('button', { type: 'button', title: 'Open the desk for two in a new tab on this computer' }, 'Open here');
        duoOpen.addEventListener('click', () => {
          const tab = window.open('about:blank', '_blank');
          void createDuoLink(duoOpts()).then((url) => {
            if (url && tab) tab.location.href = url;
            else tab?.close();
          });
        });
        children.push(
          h(
            'div',
            { class: 'row position duo-link' },
            // The title on a line of its own, so both position pickers start the next line together.
            h('div', { class: 'duo-title' }, h('strong', {}, 'Desk for two'), ' ', h('span', { class: 'muted' }, 'two commentators at one computer (a commentary unit):')),
            pickers[0],
            '+',
            pickers[1],
            duoBtn,
            duoOpen,
          ),
        );
      }
    } else if (!preparing) {
      children.push(
        h('p', { class: 'muted' }, `Commentator links can be made once the production exists in ${noEolpc ? 'Open Intercom' : 'EOLPC and Open Intercom'}.`),
      );
    }
    const controlBtn = h('button', { type: 'button', class: 'primary', hidden: !canControl(p, meta), title: 'See and adjust the commentators’ audio' }, 'Control');
    controlBtn.addEventListener('click', () => openControl(p, key()));
    children.push(h('div', { class: 'row' }, prepareBtn, activateBtn, stopBtn, controlBtn));
    detailCard.replaceChildren(...children);
  }

  // ---- Manual mode ----
  let olProductions: OlProduction[] = [];
  const pid = (p: OlProduction) => p.id ?? p._id ?? '';

  const renderSlots = () => {
    const prod = olProductions.find((p) => pid(p) === olSelect.value);
    const slots = (prod?.sources ?? []).filter((s) => s.returnFeed);
    slotSelect.replaceChildren(
      ...slots.map((s) => h('option', { value: s.mixerInput }, `${s.mixerInput} (${s.sourceId}, return ${s.returnFeed!.synced})`)),
    );
    if (!slots.length) slotSelect.append(h('option', { value: '' }, '— no guest slots —'));
  };

  const renderIntercom = (prods: IntercomProduction[]) => {
    icSelect.replaceChildren(h('option', { value: '' }, '— no talkback —'));
    for (const p of prods) {
      for (const l of p.lines ?? []) {
        icSelect.append(h('option', { value: `${p.productionId}/${l.id}` }, `${p.name} / ${l.name}`));
      }
    }
  };

  loadBtn.addEventListener('click', async () => {
    info('Loading…');
    try {
      const res = await fetch('/ol/api/v1/productions', { headers: headers() });
      if (!res.ok) throw new Error(`EOLPC productions: HTTP ${res.status} ${await res.text()}`);
      const body = await res.json();
      olProductions = Array.isArray(body) ? body : (body.productions ?? []);
      olSelect.replaceChildren(...olProductions.map((p) => h('option', { value: pid(p) }, `${p.name} — ${p.status}`)));
      renderSlots();
      renderIntercom(await listIntercomProductions(headers()).catch((err) => (fail(err), [])));
      info(`Loaded ${olProductions.length} EOLPC production(s).`);
    } catch (err) {
      fail(err);
    }
  });
  olSelect.addEventListener('change', renderSlots);

  newIcBtn.addEventListener('click', async () => {
    try {
      const prod = await createIntercomProduction(headers(), 'Commentary', ['Commentary-Desk']);
      info(`Created intercom production ${prod.productionId}.`);
      renderIntercom(await listIntercomProductions(headers()));
    } catch (err) {
      fail(err);
    }
  });

  createBtn.addEventListener('click', () => {
    const [icp, icl] = icSelect.value ? icSelect.value.split('/') : [];
    void createLink({
      productionId: olSelect.value,
      mixerInput: slotSelect.value,
      name: nameInput.value,
      position: posInput.value,
      icp,
      icl,
      hours: Number(hoursInput.value) || 6,
    });
  });

  // ---- Link creation ----
  async function createLink(opts: {
    preset?: Preset;
    productionId: string;
    mixerInput: string;
    /** Local SRT or WebRTC gateway production: no EOLPC invite. */
    transport?: Preset['transport'];
    name: string;
    position: string;
    icp?: string;
    icl?: string;
    hours: number;
  }): Promise<string | undefined> {
    const { productionId, mixerInput } = opts;
    const local = opts.transport === 'srt' || opts.transport === 'webrtc';
    if (!local && (!productionId || !mixerInput)) {
      fail(new Error('Pick an EOLPC production and guest slot.'));
      return undefined;
    }
    const name = opts.name.trim() || 'Commentator';
    const position = opts.position.trim().replace(/[^\w-]/g, '') || 'default';
    const expiresInS = Math.round(Math.min(168, Math.max(1, opts.hours)) * 3600);
    try {
      let invite: Invite | null = null;
      if (!local) {
        const res = await fetch(`/ol/api/v1/productions/${encodeURIComponent(productionId)}/guests/invites`, {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({ mixerInput, label: name, expiresInS }),
        });
        if (!res.ok) throw new Error(`Create invite: HTTP ${res.status} ${await res.text()}`);
        invite = (await res.json()) as Invite;
      }

      const tok = await fetch('/producer-api/commentator-token', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ position, productionId: opts.preset?.id, icp: opts.icp, icl: opts.icl, expiresInS }),
      });
      if (!tok.ok) throw new Error(`Commentator token: HTTP ${tok.status} ${await tok.text()}`);
      const { token: commentatorToken, companionToken, exp } = (await tok.json()) as { token: string; companionToken: string; exp: number };

      const url = new URL('/', window.location.href);
      if (invite) url.searchParams.set('invite', invite.id);
      else url.searchParams.set(opts.transport === 'webrtc' ? 'webrtc' : 'local', '1');
      // The input whose undelayed preview the page plays (when EOLPC has one).
      const src = invite && opts.preset?.prepared?.programInput;
      if (src) url.searchParams.set('src', src);
      url.searchParams.set('name', name);
      url.searchParams.set('pos', position);
      if (opts.icp && opts.icl) {
        url.searchParams.set('icp', opts.icp);
        url.searchParams.set('icl', opts.icl);
      }
      url.hash = new URLSearchParams(invite ? { t: invite.token, c: commentatorToken } : { c: commentatorToken }).toString();

      const api = `${window.location.origin}/api/${position}`;
      const q = `?token=${encodeURIComponent(companionToken)}`;
      const copy = (text: string) => {
        const b = h('button', { type: 'button' }, 'Copy');
        b.addEventListener('click', () => void navigator.clipboard.writeText(text).then(() => (b.textContent = 'Copied')));
        return b;
      };
      const others = (opts.preset?.prepared?.positions ?? []).filter((p) => p.intercomLineId && p.label !== position);
      results.prepend(
        h(
          'div',
          { class: 'card result' },
          h('h3', {}, `${name} → ${opts.preset ? `${opts.preset.name} / ` : ''}${invite ? mixerInput : `${position} (${opts.transport === 'webrtc' ? 'WebRTC gateway' : 'Local SRT'})`}`),
          h(
            'p',
            { class: 'muted' },
            `Expires ${formatTime(invite ? invite.expiresAt : exp * 1000)}. The link is shown only once.${opts.transport === 'srt' ? ' The commentator needs Local commentary on their computer; the page tells them if it is missing.' : ''}`,
          ),
          h('div', { class: 'row' }, h('code', {}, url.toString()), copy(url.toString())),
          h(
            'details',
            {},
            h('summary', {}, 'Companion URLs for this position (the commentator also sees them on their page)'),
            h(
              'pre',
              {},
              [
                ...COMPANION_COMMANDS.map((c) => `${api}/${c}${q}`),
                // Talk to one person: their line (tap = toggle; or down/up for hold).
                ...others.map((p) => `${api}/line/${p.intercomLineId}/toggle${q}   ← talk to ${p.label}`),
              ].join('\n'),
            ),
          ),
        ),
      );
      info('Link created. Send it to the commentator over a private channel, or use Open here on this computer.');
      return url.toString();
    } catch (err) {
      fail(err);
      return undefined;
    }
  }

  /**
   * One link for two commentators at one computer (src/duo.ts): per position an
   * EOLPC invite (EOLPC productions) and a commentator token; the second
   * position's fields carry a 2 (pos2, icl2, invite2, #c2, #t2).
   */
  async function createDuoLink(opts: { preset: Preset; picks: PreparedPosition[]; names: string[]; hours: number }): Promise<string | undefined> {
    const { preset, picks } = opts;
    const r = preset.prepared;
    if (!r) return undefined;
    if (picks[0].label === picks[1].label) {
      fail(new Error('Pick two different positions for the desk.'));
      return undefined;
    }
    const names = opts.names.map((n, i) => n.trim() || `Commentator ${i + 1}`);
    const expiresInS = Math.round(Math.min(168, Math.max(1, opts.hours)) * 3600);
    const openLive = preset.transport === 'openlive';
    try {
      const parts = await Promise.all(
        picks.map(async (pos, i) => {
          let invite: Invite | null = null;
          if (openLive) {
            const res = await fetch(`/ol/api/v1/productions/${encodeURIComponent(r.openLiveProductionId ?? '')}/guests/invites`, {
              method: 'POST',
              headers: headers(),
              body: JSON.stringify({ mixerInput: pos.mixerInput, label: names[i], expiresInS }),
            });
            if (!res.ok) throw new Error(`Create invite for ${pos.label}: HTTP ${res.status} ${await res.text()}`);
            invite = (await res.json()) as Invite;
          }
          const tok = await fetch('/producer-api/commentator-token', {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify({ position: pos.label, productionId: preset.id, icp: r.intercomProductionId, icl: pos.intercomLineId ?? undefined, expiresInS }),
          });
          if (!tok.ok) throw new Error(`Commentator token for ${pos.label}: HTTP ${tok.status} ${await tok.text()}`);
          const { token, exp } = (await tok.json()) as { token: string; exp: number };
          return { pos, invite, token, exp };
        }),
      );
      const url = new URL('/', window.location.href);
      url.searchParams.set('duo', '1');
      if (preset.transport === 'srt') url.searchParams.set('local', '1');
      if (preset.transport === 'webrtc') url.searchParams.set('webrtc', '1');
      if (openLive && r.programInput) url.searchParams.set('src', r.programInput);
      url.searchParams.set('icp', r.intercomProductionId);
      const hash = new URLSearchParams();
      parts.forEach(({ pos, invite, token }, i) => {
        const k = i ? '2' : '';
        url.searchParams.set(`pos${k}`, pos.label);
        url.searchParams.set(`name${k}`, names[i]);
        if (pos.intercomLineId) url.searchParams.set(`icl${k}`, pos.intercomLineId);
        if (invite) {
          url.searchParams.set(`invite${k}`, invite.id);
          hash.set(`t${k}`, invite.token);
        }
        hash.set(`c${k}`, token);
      });
      url.hash = hash.toString();
      const expires = Math.min(...parts.map((x) => (x.invite ? new Date(x.invite.expiresAt).getTime() : x.exp * 1000)));
      const copy = h('button', { type: 'button' }, 'Copy');
      copy.addEventListener('click', () => void navigator.clipboard.writeText(url.toString()).then(() => (copy.textContent = 'Copied')));
      results.prepend(
        h(
          'div',
          { class: 'card result' },
          h('h3', {}, `${names.join(' & ')} → ${preset.name} / desk for two (${picks.map((p) => p.label).join(' + ')})`),
          h(
            'p',
            { class: 'muted' },
            `Expires ${formatTime(expires)}. The link is shown only once. Open it on the computer both commentators use${preset.transport === 'srt' ? '; it needs Local commentary 0.4.0 or newer' : ''}.`,
          ),
          h('div', { class: 'row' }, h('code', {}, url.toString()), copy),
        ),
      );
      info('Desk link created. Open it on the commentary unit (paste it on its start page), or use Open here on this computer.');
      return url.toString();
    } catch (err) {
      fail(err);
      return undefined;
    }
  }
}
