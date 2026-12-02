#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * A desk for two (src/duo.ts) with a WebRTC gateway production, in a real browser, on this computer:
 *
 *   gateway stand-in (test/fake-gateway.mjs) ──WHEP──► desk page (headless Edge/Chrome)   incoming stream + PGM, once
 *   gateway stand-in ◄──WHIP /whip/commentary/1── commentator 1 ┐ fake microphones (they beep)
 *   gateway stand-in ◄──WHIP /whip/commentary/2── commentator 2 ┘
 *
 * The desk link is made as the producer page makes it (duo=1&webrtc=1). Checks: the
 * page plays the incoming stream and the PGM, each taken once for both
 * commentators; each commentary reaches its own position's WHIP address, with
 * sound only while that commentator is ON AIR; the chip and the producer list show
 * both positions running; leaving ends every session at the gateway.
 *
 *   npm run build && npm run test:duo-webrtc [-- --keep]
 *
 * Needs ffmpeg (libx264, libopus), local-commentary/bin/mediamtx
 * (node local-commentary/fetch-tools.mjs) and Edge or Chrome (BROWSER_PATH to choose).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { startFakeGateway } from './fake-gateway.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'duo-webrtc-test-'));
const OUT = process.env.SCREENSHOT_DIR ?? os.tmpdir();
const TOKEN = 'gateway-test-token';
const procs = [];
const logs = { gateway: '' };
let gateway;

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
  const [serverPort, icPort] = await Promise.all([freePort(), freePort()]);
  const browserPath = BROWSERS.find((b) => fs.existsSync(b));
  if (!browserPath) throw new Error('no Edge or Chrome found; set BROWSER_PATH');
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) throw new Error('run "npm run build" first');

  gateway = await startFakeGateway({ token: TOKEN, levels: [1, 2], log: (l) => (logs.gateway += `${l}\n`) });
  const ic = fakeIntercom().listen(icPort, '127.0.0.1');
  const base = `http://127.0.0.1:${serverPort}`;
  start('server', process.execPath, ['server/index.mjs'], {
    PORT: String(serverPort), DATA_DIR: tmp, PRODUCER_KEY: 'pk', EOLPC_URL: '', OSC_PAT: '', OSC_ACCESS_TOKEN: '',
    INTERCOM_URL: `http://127.0.0.1:${icPort}`, LIFECYCLE_TICK_MS: '500', NTP_SERVERS: 'off', PRODUCTIONS_DB_URL: '', OIDC_ISSUER: '',
  });
  await waitFor('server', async () => (await fetch(`${base}/healthz`)).ok);

  // Plan a WebRTC gateway production for two, and make a desk link as the producer page does.
  const P = { 'x-producer-key': 'pk', 'content-type': 'application/json' };
  const api = async (method, p, body) => {
    const r = await fetch(`${base}${p}`, { method, headers: P, body: body && JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${JSON.stringify(j)}`);
    return j;
  };
  await api('POST', '/producer-api/productions', {
    name: 'duo_webrtc_test', positions: 2, startsAt: new Date().toISOString(), prepareHours: 1, transport: 'webrtc',
    webrtc: {
      input: { url: `${gateway.url}/whep/program`, token: TOKEN },
      pgm: { url: `${gateway.url}/whep/pgm`, token: TOKEN },
      outputs: [1, 2].map((n) => ({ url: `${gateway.url}/whip/commentary/${n}`, token: TOKEN })),
      video: 'webcam',
    },
  });
  const prod = await waitFor('production prepared', async () => (await api('GET', '/producer-api/productions')).items.find((p) => p.status === 'prepared'));
  const positions = prod.prepared.positions.slice(0, 2);
  const url = new URL('/', base);
  url.searchParams.set('duo', '1');
  url.searchParams.set('webrtc', '1');
  url.searchParams.set('icp', prod.prepared.intercomProductionId);
  const hash = new URLSearchParams();
  for (const [i, pos] of positions.entries()) {
    const k = i ? '2' : '';
    const tok = await api('POST', '/producer-api/commentator-token', { position: pos.label, productionId: prod.id, icp: prod.prepared.intercomProductionId, icl: pos.intercomLineId, expiresInS: 3600 });
    url.searchParams.set(`pos${k}`, pos.label);
    url.searchParams.set(`name${k}`, `Tester ${i + 1}`);
    if (pos.intercomLineId) url.searchParams.set(`icl${k}`, pos.intercomLineId);
    hash.set(`c${k}`, tok.token);
  }
  url.hash = hash.toString();

  // Open the page in a headless browser with fake microphones and a camera.
  const browser = start('browser', browserPath, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${path.join(tmp, 'browser')}`, '--no-first-run',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    '--window-size=1600,900', 'about:blank',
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

  await cdp('Page.navigate', { url: url.toString() });
  const summary = await waitFor('setup page shows the gateway', () => evaluate(`document.querySelector('.local-box')?.textContent.includes('nothing to install') && document.querySelector('.local-box').textContent`));
  console.log(`Setup: ${summary}`);
  if (!summary.includes(positions[0].label) || !summary.includes(positions[1].label)) throw new Error('the setup does not name both positions');
  // Two different microphones (the fake device offers several), and the camera for commentator 1.
  await waitFor('device lists filled', () => evaluate(`[...document.querySelectorAll('.duo-seats fieldset')].every((f) => f.querySelector('select').options.length > 0)`), 15_000);
  const mics = await evaluate(`(() => { const m = [...document.querySelectorAll('.duo-seats fieldset')].map((f) => f.querySelector('select')); if (m[1].options.length > 1 && m[0].value === m[1].value) m[1].selectedIndex = (m[0].selectedIndex + 1) % m[1].options.length; return m.map((x) => x.selectedOptions[0]?.textContent); })()`);
  console.log(`Microphones: ${mics.join(' / ')}`);
  const camShown = await evaluate(`(() => { const r = document.querySelector('.cam-row'); if (!r.hidden) r.querySelector('input').checked = true; return !r.hidden; })()`);
  if (!camShown) throw new Error('no camera row for commentator 1, though the production takes webcam video');
  await waitFor('join enabled', () => evaluate(`!document.querySelector('button.primary.big').disabled`));
  await evaluate(`document.querySelector('button.primary.big').click()`);
  console.log('Joined; waiting for the incoming stream…');

  const videoState = `(() => { const v = document.querySelector('.program video'); const s = v?.srcObject;
    return { w: v?.videoWidth, h: v?.videoHeight, paused: v?.paused,
      tracks: s ? s.getTracks().map((t) => t.kind + ':' + t.readyState) : null }; })()`;
  const playing = await waitFor('incoming stream playing in the page', async () => {
    const s = await evaluate(videoState);
    return s.w > 0 && !s.paused ? s : null;
  }, 40_000);
  console.log(`Page plays the incoming stream: ${playing.w}×${playing.h}, ${playing.tracks.join(' + ')}`);
  if (!playing.tracks.some((t) => t.startsWith('audio'))) throw new Error('the incoming stream has no sound');
  if (await evaluate(`document.querySelector('.program video.pip').hidden`)) await evaluate(`document.querySelector('.view-btn').click()`);
  const pip = await waitFor('PiP playing the PGM', () => evaluate(`(() => { const p = document.querySelector('.program video.pip'); return !p.hidden && p.videoWidth > 0 ? { h: p.videoHeight, own: p.srcObject !== document.querySelector('.program video').srcObject } : null; })()`), 40_000);
  if (!pip.own || pip.h !== 360) throw new Error('the PiP does not show the PGM (360 lines, a stream of its own)');
  console.log(`PiP: the PGM, ${pip.h} lines`);

  const chipTitle = `(document.querySelector('.chips .chip')?.title ?? '')`;
  const chip = await waitFor('WebRTC chip green', () => evaluate(`document.querySelector('.chips .chip')?.className.includes('ok') && ${chipTitle}`), 30_000).catch(async (err) => {
    console.error(`Chip: ${await evaluate(`document.querySelector('.chips .chip')?.className + ' | ' + ${chipTitle}`)}`);
    throw err;
  });
  console.log(`Chip: ${chip}`);
  const posts = { ...gateway.events.posts };
  console.log(`Sessions at the gateway: incoming ${posts.program}, PGM ${posts.pgm}, commentary ${posts.commentary}`);
  if (posts.program !== 1 || posts.pgm !== 1) throw new Error('the incoming stream and the PGM must be taken once for both commentators');
  if (posts.commentary !== 2) throw new Error('expected one commentary session per commentator');

  // ON AIR for commentator 2 only: their position has sound, commentator 1's stays silent; then commentator 1 too.
  const heardSince = (n, t) => gateway.events.heard[n] > t;
  let t0 = Date.now();
  await evaluate(`document.querySelector('.seat2 .ctl.talk').click()`);
  await waitFor('commentator 2 heard at /whip/commentary/2', async () => heardSince(2, t0 + 500), 20_000);
  const quietFrom = Date.now();
  await sleep(4000);
  if (heardSince(1, quietFrom)) throw new Error('commentator 1 is off air but has sound at /whip/commentary/1');
  console.log('ON AIR commentator 2: sound at /whip/commentary/2 only');
  t0 = Date.now();
  await evaluate(`document.querySelector('.seat1 .ctl.talk').click()`);
  await waitFor('commentator 1 heard at /whip/commentary/1', async () => heardSince(1, t0 + 500), 20_000);
  console.log('ON AIR commentator 1 too: sound at /whip/commentary/1');

  const desk = await waitFor('producer sees both positions running', async () => {
    const d = (await api('GET', '/producer-api/productions')).desks?.[prod.id];
    return positions.every((p) => d?.running.includes(p.label)) ? d : null;
  });
  console.log(`Producer page: running at ${desk.running.join(', ')}`);
  const details = `[...document.querySelectorAll('details')].find((d) => d.querySelector('summary')?.textContent === 'Connection details')`;
  await evaluate(`${details}.open = true`);
  await sleep(2500);
  console.log(`--- Connection details ---\n${await evaluate(`${details}.querySelector('pre').textContent`)}\n---`);
  fs.writeFileSync(path.join(OUT, 'duo-webrtc-desk.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

  // Leaving ends the four sessions at the gateway (DELETE on each Location).
  const deletes = gateway.events.deletes;
  await evaluate(`document.querySelector('.desk header button.danger').click()`);
  await waitFor('sessions deleted at the gateway', async () => gateway.events.deletes >= deletes + 4, 10_000);
  console.log(`Left: ${gateway.events.deletes - deletes} sessions deleted at the gateway. Calls without the token refused so far: ${gateway.events.refused}.`);
  if (gateway.events.refused) throw new Error('the page called the gateway without its token');
  ws.close();
  browser.kill();
  ic.close();
}

let failed = false;
try {
  await main();
  console.log('\nPASS');
} catch (err) {
  failed = true;
  console.error(`\nFAIL: ${err.message}`);
  for (const [name, text] of Object.entries(logs)) {
    const lines = text.trim().split('\n').filter((l, i, all) => l !== all[i - 1]);
    console.error(`\n--- ${name} log (last lines) ---\n${lines.slice(-25).join('\n')}`);
  }
} finally {
  if (!args.includes('--keep')) {
    procs.forEach((p) => p.kill());
    await gateway?.stop();
    await sleep(1000);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
  for (const [name, text] of Object.entries(logs)) fs.writeFileSync(path.join(OUT, `duo-webrtc-${name}.log`), text);
  process.exit(failed ? 1 : 0);
}
