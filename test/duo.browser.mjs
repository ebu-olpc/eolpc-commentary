#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * A desk for two (src/duo.ts) with Local SRT, in a real browser, on this computer:
 *
 *   test source (vMix stand-in) ──SRT──► Local commentary ──WebRTC──► desk page (headless Edge/Chrome)
 *   test source ◄──SRT── commentator 1 ┐
 *   second receiver ◄──SRT── commentator 2 ┘ one Local commentary session, a commentary output each
 *   Stream Deck stand-in ◄──WebSocket──► desk page   (Companion's Open Intercom module, calls 1–4 and 5–8)
 *
 * Checks: the page plays the program; both commentaries arrive, each at its own
 * SRT receiver; keys from the "module" reach the right commentator only (ON AIR
 * for commentator 2, COUGH while held for commentator 1, a mic level); the
 * producer list shows both positions running; leaving stops the session.
 *
 *   npm run build && npm run test:duo [-- --keep]
 *
 * Needs ffmpeg with SRT, local-commentary/bin/mediamtx (node local-commentary/fetch-tools.mjs)
 * and Edge or Chrome (BROWSER_PATH to choose).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Its own Local commentary, so one running on 8930 (or the Local SRT test's 8940) is left alone.
const HELPER_PORT = 8980;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'duo-test-'));
const OUT = process.env.SCREENSHOT_DIR ?? os.tmpdir();
const procs = [];
const logs = {};

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

function start(name, cmd, argv, env = {}) {
  logs[name] = '';
  const child = spawn(cmd, argv, { cwd: ROOT, env: { ...process.env, ...env }, windowsHide: true });
  child.stdout.on('data', (d) => (logs[name] += d));
  child.stderr.on('data', (d) => (logs[name] += d));
  procs.push(child);
  return child;
}

async function waitFor(what, fn, ms = 20_000) {
  for (let t = 0; t < ms; t += 250) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(250);
  }
  throw new Error(`timed out: ${what}`);
}

const BROWSERS = [
  process.env.BROWSER_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

/** Just enough intercom-manager for the server to prepare a production. */
function fakeIntercom() {
  const prods = [];
  return http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const p = new URL(req.url, 'http://x').pathname;
    const send = (s, o) => res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(o));
    let m;
    if (p === '/api/v1/productionlist') return send(200, { productions: prods, totalItems: prods.length });
    if (req.method === 'POST' && p === '/api/v1/production') {
      const b = JSON.parse(body);
      const x = { productionId: String(prods.length + 1), name: b.name, lines: b.lines.map((l, i) => ({ id: String(i + 1), name: l.name, participants: [] })) };
      prods.push(x);
      return send(201, { productionId: x.productionId });
    }
    if ((m = p.match(/^\/api\/v1\/production\/(\d+)$/))) {
      const x = prods.find((y) => y.productionId === m[1]);
      if (req.method === 'DELETE') return send(200, 'Deleted');
      return x ? send(200, x) : send(404, {});
    }
    send(404, { error: 'fake intercom: sessions are not simulated' });
  });
}

async function main() {
  const [serverPort, icPort, progPort, commPort1, commPort2, oiPort1, oiPort2] = await Promise.all([freePort(), freePort(), freePort(), freePort(), freePort(), freePort(), freePort()]);
  await new Promise((resolve, reject) => {
    const s = net.createServer().once('error', () => reject(new Error(`port ${HELPER_PORT} is in use`))).listen(HELPER_PORT, '127.0.0.1', () => s.close(resolve));
  });
  const browserPath = BROWSERS.find((b) => fs.existsSync(b));
  if (!browserPath) throw new Error('no Edge or Chrome found; set BROWSER_PATH');
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) throw new Error('run "npm run build" first');

  const ic = fakeIntercom().listen(icPort, '127.0.0.1');
  const base = `http://127.0.0.1:${serverPort}`;
  start('server', process.execPath, ['server/index.mjs'], {
    PORT: String(serverPort), DATA_DIR: tmp, PRODUCER_KEY: 'pk', EOLPC_URL: '', OSC_PAT: '', OSC_ACCESS_TOKEN: '',
    INTERCOM_URL: `http://127.0.0.1:${icPort}`, LIFECYCLE_TICK_MS: '500', NTP_SERVERS: 'off', PRODUCTIONS_DB_URL: '', OIDC_ISSUER: '',
  });
  // The production (program out, commentator 1 in), and a second receiver for commentator 2.
  start('source1', process.execPath, ['local-commentary/test-source.mjs', '--program-port', String(progPort), '--commentary-port', String(commPort1)]);
  start('source2', process.execPath, ['local-commentary/test-source.mjs', '--no-program', '--commentary-port', String(commPort2)]);
  start('helper', process.execPath, ['local-commentary/helper.mjs'], { LOCAL_COMMENTARY_DATA: path.join(tmp, 'helper'), LOCAL_COMMENTARY_PORT: String(HELPER_PORT) });

  // Companion's Open Intercom module, as the page sees it.
  // Companion's Open Intercom module, twice: one connection per commentator.
  const decks = [oiPort1, oiPort2].map((port) => {
    const deck = { ws: null, last: null, server: new WebSocketServer({ port, host: '127.0.0.1' }) };
    deck.server.on('connection', (ws) => {
      deck.ws = ws;
      ws.on('message', (d) => (deck.last = JSON.parse(String(d))));
    });
    return deck;
  });
  const press = (seat, action, index) => decks[seat].ws.send(JSON.stringify({ action, index }));

  await waitFor('server', async () => (await fetch(`${base}/healthz`)).ok);
  const health = await waitFor('Local commentary ready', async () => {
    const h = await (await fetch(`http://127.0.0.1:${HELPER_PORT}/health`)).json();
    return h.ready ? h : null;
  }, 120_000);
  console.log(`Local commentary ${health.version} ready (encoder ${health.encoder})`);

  const P = { 'x-producer-key': 'pk', 'content-type': 'application/json' };
  const api = async (method, p, body) => {
    const r = await fetch(`${base}${p}`, { method, headers: P, body: body && JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${JSON.stringify(j)}`);
    return j;
  };
  await api('POST', '/producer-api/productions', {
    name: 'duo_browser_test', positions: 2, startsAt: new Date().toISOString(), prepareHours: 1, transport: 'srt',
    srt: {
      input: { mode: 'caller', host: '127.0.0.1', port: progPort, latency: 200 },
      outputs: [{ mode: 'caller', host: '127.0.0.1', port: commPort1, latency: 200 }, { mode: 'caller', host: '127.0.0.1', port: commPort2, latency: 200 }],
      preview: '720p', video: 'webcam',
    },
  });
  const prod = await waitFor('production prepared', async () => (await api('GET', '/producer-api/productions')).items.find((p) => p.status === 'prepared'));
  const [p1, p2] = prod.prepared.positions;
  const icp = prod.prepared.intercomProductionId;
  // The desk link, as the producer page's "Desk for two" makes it.
  const tokens = await Promise.all(
    [p1, p2].map((pos) => api('POST', '/producer-api/commentator-token', { position: pos.label, productionId: prod.id, icp, icl: pos.intercomLineId, expiresInS: 3600 })),
  );
  const q = new URLSearchParams({ duo: '1', local: '1', lcport: String(HELPER_PORT), icp, pos: p1.label, pos2: p2.label, name: 'Anna', name2: 'Ben', icl: p1.intercomLineId, icl2: p2.intercomLineId });
  const link = `${base}/?${q}#${new URLSearchParams({ c: tokens[0].token, c2: tokens[1].token })}`;

  const browser = start('browser', browserPath, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${path.join(tmp, 'browser')}`, '--no-first-run',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    '--window-size=1700,950', 'about:blank',
  ]);
  const devtools = await waitFor('browser', async () => logs.browser.match(/DevTools listening on (ws:\S+)/)?.[1]);
  const targets = await (await fetch(`http://127.0.0.1:${new URL(devtools).port}/json`)).json();
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => ws.on('open', r));
  let id = 0;
  const cdp = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const my = ++id;
      const onMsg = (d) => {
        const m = JSON.parse(d);
        if (m.id !== my) return;
        ws.off('message', onMsg);
        if (m.error) reject(new Error(m.error.message));
        else resolve(m.result);
      };
      ws.on('message', onMsg);
      ws.send(JSON.stringify({ id: my, method, params }));
    });
  const evaluate = async (expression) => (await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value;

  // The page finds the "module" here instead of ws://localhost:12345.
  await cdp('Page.navigate', { url: `${base}/healthz` });
  await waitFor('origin loaded', () => evaluate(`location.pathname === '/healthz'`));
  await evaluate(`localStorage.setItem('commentary.duo.oiUrl1', JSON.stringify('ws://127.0.0.1:${oiPort1}')); localStorage.setItem('commentary.duo.oiUrl2', JSON.stringify('ws://127.0.0.1:${oiPort2}'))`);
  await cdp('Page.navigate', { url: link });
  await waitFor('setup shows Local commentary running', () => evaluate(`document.querySelector('.local-box')?.textContent.includes('is running')`), 30_000);
  // Two different microphones (the fake device offers several), and a camera for commentator 1 only.
  await waitFor('device lists filled', () => evaluate(`[...document.querySelectorAll('.duo-seats fieldset')].every((f) => f.querySelector('select').options.length > 0)`), 15_000);
  const mics = await evaluate(`(() => { const m = [...document.querySelectorAll('.duo-seats fieldset')].map((f) => f.querySelector('select')); if (m[1].options.length > 1 && m[0].value === m[1].value) m[1].selectedIndex = (m[0].selectedIndex + 1) % m[1].options.length; return m.map((x) => x.selectedOptions[0]?.textContent); })()`);
  console.log(`Microphones: ${mics.join(' / ')}`);
  const camRows = await evaluate(`[...document.querySelectorAll('.duo-seats .cam-row')].map((r) => { const c = r.querySelector('input'); if (!r.hidden && !c.checked) c.click(); return !r.hidden && c.checked; })`);
  if (JSON.stringify(camRows) !== '[true,false]') throw new Error(`camera rows: ${JSON.stringify(camRows)}`);
  console.log('Send camera ticked for commentator 1; commentator 2 has no camera option.');
  await waitFor('join enabled', () => evaluate(`!document.querySelector('button.primary.big').disabled`));
  await evaluate(`document.querySelector('button.primary.big').click()`);
  console.log('Joined; waiting for the program…');

  const playing = await waitFor('program playing', () => evaluate(`(() => { const v = document.querySelector('.program video'); return v && v.videoWidth > 0 && !v.paused ? v.videoWidth + '×' + v.videoHeight : null; })()`), 40_000);
  console.log(`Page plays the program: ${playing}`);
  // A panel under the picture, opened and scrolled to its end, must still show its summary (to close it),
  // and only one panel is open at a time; the desk stays within the screen.
  const panels = await evaluate(`(async () => {
    const box = document.querySelector('.duo-details');
    const all = [...box.querySelectorAll('details')];
    const out = [];
    for (const d of all) {
      d.querySelector('summary').click();
      await new Promise((r) => setTimeout(r, 300));
      box.scrollTop = box.scrollHeight;
      await new Promise((r) => setTimeout(r, 100));
      const s = d.querySelector('summary').getBoundingClientRect();
      const b = box.getBoundingClientRect();
      out.push({ name: d.querySelector('summary').textContent, open: all.filter((x) => x.open).length, visible: s.top >= b.top - 1 && s.bottom <= b.bottom + 1 && s.bottom <= innerHeight });
      d.querySelector('summary').click();
    }
    return { out, deskBottom: Math.round(document.querySelector('.desk').getBoundingClientRect().bottom), screen: innerHeight };
  })()`);
  console.log(`Panels: ${panels.out.map((p) => `${p.name}: summary ${p.visible ? 'in view' : 'OUT OF VIEW'} at the end, ${p.open} open`).join('; ')}`);
  if (!panels.out.every((p) => p.visible && p.open === 1) || panels.deskBottom > panels.screen) throw new Error(`panels under the picture: ${JSON.stringify(panels)}`);
  const chip = await waitFor('both commentaries running', () => evaluate(`(() => { const t = document.querySelector('.chips .chip').title; return /Anna running, Ben running/.test(t) && t; })()`), 40_000);
  console.log(`SRT chip: ${chip}`);
  const receiving = (name) => /\[commentary\] receiving: \d/.test(logs[name]) || /receiving: [^\n]*bytes/.test(logs[name]);
  await waitFor('commentary 1 at its receiver', async () => receiving('source1'), 30_000);
  await waitFor('commentary 2 at its own receiver', async () => receiving('source2'), 30_000);
  console.log('Both commentaries arrive, each at its own SRT receiver.');
  await waitFor('camera 1 encoded', async () => /\[camera\] running/.test(logs.helper), 30_000);
  if (/\[camera2\]/.test(logs.helper)) throw new Error('a camera was started for commentator 2');
  console.log('Commentator 1’s camera is encoded; commentator 2 sends black.');

  // ---- The Stream Deck (the module's side) ----
  await waitFor('each commentator reports 8 calls to their own module', async () => decks.every((d) => d.last?.numberOfCalls === 8), 15_000);
  for (const [k, d] of decks.entries()) console.log(`Module ${k + 1} sees: ${d.last.calls.map((c) => `${c.index} ${c.lineName.replace(/\\n/g, ' / ')}`).join(' | ')}`);
  const name = (k) => decks[k].last.calls[7].lineName;
  if (!name(0).startsWith('Anna') || !name(1).startsWith('Ben')) throw new Error(`module connections mixed up: ${name(0)} / ${name(1)}`);
  const badges = () => evaluate(`[...document.querySelectorAll('.seat .state-badge')].map((b) => b.textContent)`);
  press(1, 'toggle_input_mute', 1); // commentator 2: ON AIR
  await waitFor('commentator 2 on air', async () => JSON.stringify(await badges()) === JSON.stringify(['OFF AIR', 'ON AIR']), 5000);
  press(0, 'toggle_global_mute'); // commentator 1: COUGH held
  await waitFor('commentator 1 coughs', async () => (await badges())[0].startsWith('COUGH'), 5000);
  press(0, 'toggle_global_mute'); // released at once: COUGH is momentary, so it ends
  await waitFor('commentator 1 back', async () => (await badges())[0] === 'OFF AIR', 5000);
  press(0, 'increase_volume', 3);
  press(0, 'increase_volume', 3);
  const micLevels = await waitFor('mic level from the knob', async () => {
    const v = await evaluate(`[...document.querySelectorAll('.seat .levels label')].filter((l) => l.textContent.startsWith('Microphone')).map((l) => l.querySelector('input').value)`);
    return v[0] === '1.1' ? v : null;
  }, 5000);
  console.log(`Keys: ON AIR reached commentator 2 only, COUGH commentator 1 only; mic levels now ${micLevels.join(' / ')}`);
  if ((await badges())[1] !== 'ON AIR') throw new Error('commentator 2 left the air');

  const desk = await waitFor('producer sees both positions running', async () => {
    const d = (await api('GET', '/producer-api/productions')).desks?.[prod.id];
    return d?.running.length === 2 ? d : null;
  }, 15_000);
  const onAir = (await api('GET', '/producer-api/productions')).onAir?.[prod.id] ?? [];
  console.log(`Producer page: running ${desk.running.join(', ')}; on air ${onAir.join(', ') || 'nobody'}`);
  if (JSON.stringify(onAir) !== JSON.stringify([p2.label])) throw new Error(`on air should be ${p2.label} only`);

  // ---- The producer's Control on the real desk page ----
  const ctl = new WebSocket(`${base.replace('http', 'ws')}/control?production=${prod.id}&key=pk`, { headers: { origin: base } });
  const toCtl = [];
  ctl.on('message', (d) => toCtl.push(JSON.parse(String(d))));
  await new Promise((r, j) => (ctl.once('open', r), ctl.once('error', j)));
  const snap = await waitFor('Control snapshot', async () => toCtl.find((m) => m.type === 'snapshot'), 5000);
  const names = Object.values(snap.desks).map((d) => d.info?.name).sort();
  if (JSON.stringify(names) !== JSON.stringify(['Anna', 'Ben'])) throw new Error(`Control snapshot: ${JSON.stringify(snap.desks)}`);
  // Device profiles: Edge's fake devices are "other" (USB headset), so sidetone and the partner come from the page.
  for (const d of Object.values(snap.desks)) {
    if (d.info?.kind !== 'other' || d.levels?.sidetoneLevel !== 0.25 || d.levels?.otherLevel !== 0.8) throw new Error(`profile not applied: ${JSON.stringify(d)}`);
  }
  // The Audio popup: closed at first, opens with the seat's sliders and the device, closes again.
  const audioCheck = await evaluate(`(async () => {
    const seat = document.querySelector('.seat1');
    const dlg = seat.querySelector('dialog.audio-dialog');
    const was = dlg.open;
    seat.querySelector('.audio-btn').click();
    const opened = dlg.open && dlg.getBoundingClientRect().width > 200;
    const text = dlg.textContent;
    const sliders = dlg.querySelectorAll('input[type=range]').length;
    dlg.querySelector('.card-head button').click();
    return { was, opened, sliders, headset: text.includes('USB headset or sound card'), hearBen: text.includes('Hear Ben'), closed: !dlg.open };
  })()`);
  if (audioCheck.was || !audioCheck.opened || audioCheck.sliders !== 5 || !audioCheck.headset || !audioCheck.hearBen || !audioCheck.closed) throw new Error(`Audio popup: ${JSON.stringify(audioCheck)}`);
  console.log('Audio: profile for a USB headset applied to both (sidetone 25 %, partner 80 %); popup opens with 5 sliders and closes');
  await evaluate(`document.querySelector('.seat2 .audio-btn').click(), true`);
  await sleep(300);
  fs.writeFileSync(path.join(OUT, 'duo-audio.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await evaluate(`document.querySelector('.seat2 dialog.audio-dialog').close(), true`);
  const meters = await waitFor('real meters from both commentators', async () => {
    const got = {};
    for (const m of toCtl.filter((x) => x.type === 'meters')) got[m.position] = m.meters;
    return got[p1.label] && got[p2.label] && got[p1.label].mic > -100 ? got : null;
  }, 5000).catch((err) => {
    console.log(`Control messages so far: ${JSON.stringify(toCtl.filter((m) => m.type === 'meters').slice(-6))}`);
    throw err;
  });
  console.log(`Control: snapshot of ${names.join(' and ')}; meters ${p1.label} mic ${meters[p1.label].mic} dB, ${p2.label} mic ${meters[p2.label].mic} dB`);
  // Connection health from both commentators: the shared incoming SRT, each one's own commentary out, each one's deck.
  const healthOf = await waitFor('connection health from both commentators', async () => {
    const got = {};
    for (const m of toCtl.filter((x) => x.type === 'health')) got[m.position] = m.health;
    const fine = (hl) => ['Incoming stream (SRT)', 'Commentary out (SRT)', 'Stream Deck'].every((n) => hl?.links.some((l) => l.name === n && l.grade === 'ok'));
    return fine(got[p1.label]) && fine(got[p2.label]) ? got : null;
  }, 8000).catch((err) => {
    console.log(`health so far: ${JSON.stringify(toCtl.filter((m) => m.type === 'health').slice(-2))}`);
    throw err;
  });
  const row = (hl, n) => hl.links.find((l) => l.name === n);
  console.log(`Health: ${p1.label} ${healthOf[p1.label].links.map((l) => `${l.name} ${l.grade}`).join(', ')}; CPU ${healthOf[p1.label].cpu} %; commentary out notes: ${row(healthOf[p1.label], 'Commentary out (SRT)').note ?? '-'} / ${row(healthOf[p2.label], 'Commentary out (SRT)').note ?? '-'}`);
  ctl.send(JSON.stringify({ type: 'set', position: p1.label, patch: { micLevel: 0.5, sidetoneLevel: 0.3 } }));
  const micNow = await waitFor('Anna\'s mic slider follows the producer', async () => {
    const v = await evaluate(`[...document.querySelectorAll('.seat1 .levels label')].filter((l) => /^(Microphone|Own mic)/.test(l.textContent)).map((l) => l.querySelector('input').value)`);
    return v[0] === '0.5' && v[1] === '0.3' ? v : null;
  }, 5000);
  const toastText = await evaluate(`document.body.textContent.includes("The producer set Anna's microphone to 50 %, sidetone to 30 %")`);
  if (!toastText) throw new Error('no note to the commentator about the producer\'s change');
  await waitFor('the change comes back to Control', async () => toCtl.some((m) => m.type === 'levels' && m.position === p1.label && m.levels.micLevel === 0.5), 5000);
  ctl.send(JSON.stringify({ type: 'command', position: p2.label, command: 'mode/off' }));
  await waitFor('Ben taken off air', async () => (await badges())[1] === 'OFF AIR', 5000);
  ctl.send(JSON.stringify({ type: 'command', position: p2.label, command: 'mode/talk' }));
  await sleep(500);
  if ((await badges())[1] !== 'OFF AIR') throw new Error('the producer put a commentator on air');
  console.log(`Control: Anna's mic and sidetone now ${micNow.join(' / ')} on her page (and told); Ben taken off air; "on air" refused`);

  // The air limiter: Anna on air with her (fake, beeping) mic at +6 dB; Control sees it limiting.
  ctl.send(JSON.stringify({ type: 'set', position: p1.label, patch: { micLevel: 2 } }));
  await evaluate(`document.querySelector('.seat1 .ctl.talk').click(), true`);
  await waitFor('Anna on air', async () => (await badges())[0] === 'ON AIR', 5000);
  const since = toCtl.length;
  const limited = await waitFor('Control reports the limiter working', async () => toCtl.slice(since).find((m) => m.type === 'meters' && m.position === p1.label && m.meters.limit <= -1)?.meters, 8000).catch((err) => {
    console.log(`meters: ${JSON.stringify(toCtl.slice(since).filter((m) => m.type === 'meters').slice(-4))}`);
    throw err;
  });
  // Switched off from Control: her tickbox follows, she is told, and the limiting stops.
  ctl.send(JSON.stringify({ type: 'set', position: p1.label, patch: { airLimiter: false } }));
  await waitFor('Anna\'s limiter tickbox follows', async () => evaluate(`!document.querySelector('.seat1 .air-switches input').checked`), 5000);
  if (!(await evaluate(`document.body.textContent.includes("The producer set Anna's limiter on air off")`))) throw new Error('no note about the limiter');
  // The meters report the peak of each 250 ms: skip the window that began before the switch.
  await sleep(400);
  const since2 = toCtl.length;
  await sleep(1000);
  const after = toCtl.slice(since2).filter((m) => m.type === 'meters' && m.position === p1.label);
  if (!after.length || after.some((m) => m.meters.limit !== 0)) throw new Error(`limiter still working when off: ${JSON.stringify(after)}`);
  ctl.send(JSON.stringify({ type: 'set', position: p1.label, patch: { airLimiter: true, micLevel: 1 } }));
  await evaluate(`document.querySelector('.seat1 .ctl.talk').click(), true`);
  console.log(`Limiter: Anna on air at mic level 2 → Control shows ${limited.limit} dB (mic ${limited.mic} dB); switched off from Control → her tickbox off, she is told, 0 dB`);
  ctl.close();

  // The Control view itself, in a second tab with the producer page.
  const devPort = new URL(devtools).port;
  const tab = await (await fetch(`http://127.0.0.1:${devPort}/json/new?${encodeURIComponent(`${base}/producer#key=pk`)}`, { method: 'PUT' })).json();
  const ws2 = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => ws2.on('open', r));
  let id2 = 0;
  const cdp2 = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const my = ++id2;
      const onMsg = (d) => {
        const m = JSON.parse(d);
        if (m.id !== my) return;
        ws2.off('message', onMsg);
        if (m.error) reject(new Error(m.error.message));
        else resolve(m.result);
      };
      ws2.on('message', onMsg);
      ws2.send(JSON.stringify({ id: my, method, params }));
    });
  const ev2 = async (expression) => (await cdp2('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value;
  await cdp2('Emulation.setDeviceMetricsOverride', { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitFor('production tile', () => ev2(`!!document.querySelector('.tile')`), 15_000);
  await ev2(`document.querySelector('.tile:not(.active)')?.click(), true`);
  await waitFor('Control button', () => ev2(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent === 'Control' && !x.hidden); if (b) b.click(); return !!b; })()`), 15_000);
  const cardsSeen = await waitFor('Control cards with live meters', () => ev2(`(() => { const c = [...document.querySelectorAll('.control-desk')]; return c.length === 2 && c.every((x) => !x.classList.contains('offline')) && document.querySelector('.control-meter .meter-fill')?.style.width ? c.map((x) => x.querySelector('h3').textContent) : null; })()`), 10_000);
  await sleep(800);
  const controlShot = path.join(OUT, 'duo-control.png');
  fs.writeFileSync(controlShot, Buffer.from((await cdp2('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  console.log(`Control view: ${cardsSeen.join(' | ')}; screenshot ${controlShot}`);
  await ev2(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), true`);
  ws2.close();

  await sleep(1500);
  const shot = path.join(OUT, 'duo-desk.png');
  fs.writeFileSync(shot, Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  console.log(`Screenshot: ${shot}`);

  await evaluate(`document.querySelector('.desk header button.danger').click()`);
  await waitFor('session stopped', async () => !(await (await fetch(`http://127.0.0.1:${HELPER_PORT}/health`)).json()).busy);
  console.log('Left: Local commentary session stopped.');
  ws.close();
  browser.kill();
  ic.close();
  decks.forEach((d) => d.server.close());
}

let failed = false;
try {
  await main();
  console.log('\nPASS');
} catch (err) {
  failed = true;
  console.error(`\nFAIL: ${err.message}`);
  for (const [name, text] of Object.entries(logs)) {
    const lines = text.trim().split('\n').filter((l, i, all) => l.replace(/^\d\d:\d\d:\d\d /, '') !== all[i - 1]?.replace(/^\d\d:\d\d:\d\d /, ''));
    console.error(`\n--- ${name} log (last lines) ---\n${lines.slice(-20).join('\n')}`);
  }
} finally {
  if (!args.includes('--keep')) {
    procs.forEach((p) => p.kill());
    await sleep(1500);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
  for (const [name, text] of Object.entries(logs)) fs.writeFileSync(path.join(OUT, `duo-${name}.log`), text);
  process.exit(failed ? 1 : 0);
}
