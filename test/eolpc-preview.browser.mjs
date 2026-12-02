#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * EOLPC commentator preview end to end, in a real browser, on this computer:
 *
 *   fake EOLPC (this file) ── guest API, WHIP/WHEP forwarded to ──► gateway stand-in (test/fake-gateway.mjs)
 *     source preview  = the stand-in's 720p stream with a 440 Hz tone (undelayed source, with its sound)
 *     return (PGM)    = the stand-in's 360p PGM (no sound)
 *     guest WHIP      = the stand-in's commentary 1
 *
 * The commentary server is pointed at the fake EOLPC. A production is planned
 * on the producer API (the main source gets commentatorPreview), started, a guest
 * invite made through the server's /ol proxy, and the commentator page joined.
 * Checks, as with Local SRT: the incoming stream (the picked input's preview) is
 * big and heard (checked with Loopback: its tone goes back as the commentary), the
 * PGM is the picture-in-picture, and there is no swap; Control lists both
 * connections; leaving closes the preview; the desk for two opens the preview once
 * (commentator 1's guest) and shows it big.
 *
 *   npm run build && npm run test:eolpc-preview [-- --keep]
 *
 * Needs ffmpeg (libx264, libopus), local-commentary/bin/mediamtx and Edge or Chrome (BROWSER_PATH).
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eolpc-preview-test-'));
const OUT = process.env.SCREENSHOT_DIR ?? os.tmpdir();
const GW_TOKEN = 'gateway-test-token';
const procs = [];
const logs = { gateway: '', eolpc: '' };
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

/**
 * Just enough EOLPC: productions and source assignments (with commentatorPreview,
 * as in v0.8.0), activation, guest invites, and the guest API, its WHIP/WHEP forwarded
 * to the gateway stand-in.
 */
function fakeEolpc() {
  const prods = [];
  const invites = new Map();
  const events = { previewPosts: 0, previewDeletes: 0, returnPosts: 0, joins: 0 };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString();
    const p = new URL(req.url, 'http://x').pathname;
    logs.eolpc += `${req.method} ${p}\n`;
    const send = (s, o) => res.writeHead(s, { 'content-type': 'application/json' }).end(o === undefined ? '' : JSON.stringify(o));
    let m;
    if (req.method === 'GET' && p === '/api/v1/productions') return send(200, prods);
    if (req.method === 'POST' && p === '/api/v1/productions') {
      const x = { _id: `ol-${prods.length + 1}`, name: JSON.parse(body).name, status: 'inactive', sources: [], createdAt: new Date().toISOString() };
      prods.push(x);
      return send(201, x);
    }
    if ((m = p.match(/^\/api\/v1\/productions\/([\w-]+)$/))) {
      const x = prods.find((y) => y._id === m[1]);
      return x ? send(200, x) : send(404, { error: 'Production not found' });
    }
    if ((m = p.match(/^\/api\/v1\/productions\/([\w-]+)\/sources$/))) {
      const x = prods.find((y) => y._id === m[1]);
      const b = JSON.parse(body);
      x.sources = x.sources.filter((s) => s.mixerInput !== b.mixerInput).concat(b);
      return send(201, b);
    }
    if ((m = p.match(/^\/api\/v1\/productions\/([\w-]+)\/(activate|deactivate)$/))) {
      const x = prods.find((y) => y._id === m[1]);
      x.status = m[2] === 'activate' ? 'active' : 'inactive';
      return send(200, {});
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/v1\/productions\/([\w-]+)\/guests\/invites$/))) {
      const b = JSON.parse(body);
      const id = `inv-${invites.size + 1}`;
      invites.set(id, { productionId: m[1], mixerInput: b.mixerInput, token: `token-${id}` });
      return send(201, { id, token: `token-${id}`, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    }
    if (p === '/api/v1/ice-servers') return send(200, { iceServers: [{ urls: 'stun:127.0.0.1:3478' }] });

    // ---- the guest API ----
    if (!(m = p.match(/^\/api\/v1\/guests\/([\w-]+)(\/.*)$/))) return send(404, { error: `fake EOLPC: ${req.method} ${p}` });
    const [, inv, rest] = m;
    const invite = invites.get(inv);
    if (!invite || req.headers.authorization !== `Bearer ${invite.token}`) return send(401, { error: 'Invalid or expired invite' });
    const prod = prods.find((y) => y._id === invite.productionId);
    const base = `/api/v1/guests/${inv}`;
    if (rest === '/join') {
      events.joins++;
      if (prod.status !== 'active') return send(409, { error: 'Production is not active' });
      // As EOLPC: previews of flagged inputs, only while active.
      const previews = prod.sources
        .filter((s) => s.commentatorPreview)
        .map((s) => ({ mixerInput: s.mixerInput, label: 'Camera 1', url: `${base}/previews/${s.mixerInput}/whep` }));
      return send(200, {
        guestId: `g-${inv}`,
        whipUrl: `${base}/whip`,
        returnOnly: false,
        feeds: [{ id: 'picture', url: `${base}/returns/picture/whep`, video: true }],
        defaultMode: 'program-minus',
        previews,
      });
    }
    if (rest === '/session/mute' || (rest === '/session' && req.method === 'DELETE')) return send(200, {});
    // WHIP / WHEP: forwarded to the stand-in; its session URL kept under this guest's path.
    const forward = async (method, target) => {
      const r = await fetch(`${gateway.url}${target}`, {
        method,
        headers: { authorization: `Bearer ${GW_TOKEN}`, ...(method === 'POST' ? { 'content-type': 'application/sdp' } : {}) },
        body: method === 'POST' ? body : undefined,
      });
      const headers = { 'content-type': r.headers.get('content-type') ?? 'application/sdp' };
      const loc = r.headers.get('location');
      if (loc) headers.location = `${base}/sess${new URL(loc, gateway.url).pathname}`;
      res.writeHead(r.status, headers).end(Buffer.from(await r.arrayBuffer()));
    };
    if (req.method === 'POST' && rest === '/whip') return forward('POST', '/whip/commentary/1');
    if (req.method === 'POST' && rest === '/returns/picture/whep') return events.returnPosts++, forward('POST', '/whep/pgm');
    if (req.method === 'POST' && (m = rest.match(/^\/previews\/([\w-]+)\/whep$/))) {
      if (!prod.sources.find((s) => s.mixerInput === m[1])?.commentatorPreview) return send(404, { error: 'No commentator preview on this input' });
      events.previewPosts++;
      return forward('POST', '/whep/program');
    }
    if (req.method === 'DELETE' && (m = rest.match(/^\/sess(\/.*)$/))) {
      if (/program/.test(m[1])) events.previewDeletes++;
      return forward('DELETE', m[1]);
    }
    send(404, { error: `fake EOLPC guest API: ${req.method} ${rest}` });
  });
  return { server, prods, events };
}

async function main() {
  const [serverPort, icPort, olPort] = await Promise.all([freePort(), freePort(), freePort()]);
  const browserPath = BROWSERS.find((b) => fs.existsSync(b));
  if (!browserPath) throw new Error('no Edge or Chrome found; set BROWSER_PATH');
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) throw new Error('run "npm run build" first');

  gateway = await startFakeGateway({ token: GW_TOKEN, levels: [1], log: (l) => (logs.gateway += `${l}\n`) });
  const ic = fakeIntercom().listen(icPort, '127.0.0.1');
  const ol = fakeEolpc();
  ol.server.listen(olPort, '127.0.0.1');
  const base = `http://127.0.0.1:${serverPort}`;
  start('server', process.execPath, ['server/index.mjs'], {
    PORT: String(serverPort), DATA_DIR: tmp, PRODUCER_KEY: 'pk', EOLPC_URL: `http://127.0.0.1:${olPort}`, OSC_PAT: '', OSC_ACCESS_TOKEN: '',
    INTERCOM_URL: `http://127.0.0.1:${icPort}`, LIFECYCLE_TICK_MS: '500', NTP_SERVERS: 'off', PRODUCTIONS_DB_URL: '', OIDC_ISSUER: '',
  });
  await waitFor('server', async () => (await fetch(`${base}/healthz`)).ok);

  // ---- Plan and start an EOLPC production; the main source gets the commentator preview ----
  const P = { 'x-producer-key': 'pk', 'content-type': 'application/json' };
  const api = async (method, p, body) => {
    const r = await fetch(`${base}${p}`, { method, headers: P, body: body && JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${JSON.stringify(j)}`);
    return j;
  };
  await api('POST', '/producer-api/productions', {
    name: 'preview_browser_test', positions: 2, startsAt: new Date().toISOString(), prepareHours: 1,
    content: { sources: ['src-camera'], clips: [], graphics: [], pips: 0 },
  });
  const prod = await waitFor('production prepared', async () => (await api('GET', '/producer-api/productions')).items.find((p) => p.status === 'prepared'));
  const olProd = ol.prods.find((x) => x._id === prod.prepared.openLiveProductionId);
  const flagged = olProd.sources.filter((s) => s.commentatorPreview).map((s) => `${s.mixerInput}=${s.sourceId}`);
  console.log(`Prepared: program input ${prod.prepared.programInput}, preview ${prod.prepared.preview}; flagged in EOLPC: ${flagged.join(', ')}`);
  if (!prod.prepared.preview || flagged.join() !== 'video_in_0=src-camera') throw new Error('the main source did not get the commentator preview');
  await api('POST', `/producer-api/productions/${prod.id}/activate`);
  await waitFor('EOLPC production active', async () => olProd.status === 'active');

  // A link as the producer page makes it: an invite through the /ol proxy, a commentator token, src=<program input>.
  const linkFor = async (pos, name) => {
    const invite = await api('POST', `/ol/api/v1/productions/${olProd._id}/guests/invites`, { mixerInput: pos.mixerInput, label: name, expiresInS: 3600 });
    const tok = await api('POST', '/producer-api/commentator-token', { position: pos.label, productionId: prod.id, icp: prod.prepared.intercomProductionId, icl: pos.intercomLineId, expiresInS: 3600 });
    return { invite, token: tok.token };
  };
  const [pos1, pos2] = prod.prepared.positions;
  const one = await linkFor(pos1, 'Tester');
  const link = `${base}/?invite=${one.invite.id}&src=${prod.prepared.programInput}&name=Tester&pos=${pos1.label}&icp=${prod.prepared.intercomProductionId}&icl=${pos1.intercomLineId}#t=${one.invite.token}&c=${encodeURIComponent(one.token)}`;

  // ---- The browser ----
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
  const screenshot = async (name) =>
    fs.writeFileSync(path.join(OUT, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  // Start each page with the PiP on, whatever an earlier run left.
  await cdp('Page.navigate', { url: `${base}/healthz` });
  await waitFor('origin loaded', () => evaluate(`location.pathname === '/healthz'`));
  await evaluate(`localStorage.setItem('commentary.pip', 'true')`);

  // ---- The single commentator page ----
  await cdp('Page.navigate', { url: link });
  await waitFor('join enabled', () => evaluate(`!!document.querySelector('button.primary.big') && !document.querySelector('button.primary.big').disabled`));
  // Notes (toasts) fade: keep every text that appears.
  await evaluate(`(() => { window.__seen = ''; new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => (window.__seen += ' ' + (n.textContent ?? ''))))).observe(document.body, { subtree: true, childList: true }); })()`);
  await evaluate(`document.querySelector('button.primary.big').click()`);
  console.log('Joined; waiting for the pictures…');

  const pictures = `(() => { const v = document.querySelector('.program video'); const p = document.querySelector('.program video.pip');
    const extra = [...document.querySelectorAll('.view-btn')].filter((b) => !b.hidden && !/^(PiP|Fullscreen|Exit fullscreen)$/.test(b.textContent)).map((b) => b.textContent);
    return { big: v?.videoHeight, bigAudio: v?.srcObject?.getAudioTracks().length ?? 0, pip: p?.hidden ? null : p?.videoHeight, extra }; })()`;
  const first = await waitFor('incoming stream big (720), PGM in the PiP (360)', async () => {
    const s = await evaluate(pictures);
    return s.big === 720 && s.pip === 360 ? s : null;
  }, 40_000).catch(async (err) => {
    console.error('Pictures:', JSON.stringify(await evaluate(pictures)));
    throw err;
  });
  console.log(`Big picture: the incoming stream (${first.big} lines, ${first.bigAudio} audio track), PiP: the PGM (${first.pip} lines)`);
  if (first.extra.length) throw new Error(`unexpected picture buttons: ${first.extra.join(', ')} (no swap, as with SRT)`);
  if (ol.events.previewPosts !== 1) throw new Error(`preview opened ${ol.events.previewPosts} times`);
  const toast = await evaluate(`window.__seen.includes('Incoming stream: Camera 1, undelayed')`);
  if (!toast) throw new Error('no note naming the incoming stream');
  await screenshot('eolpc-preview-source.png');

  // ---- The incoming stream is what is heard: Loopback sends the heard stream back as the commentary ----
  const details = `[...document.querySelectorAll('details')].find((d) => d.querySelector('summary')?.textContent === 'Connection details')`;
  await evaluate(`(() => { ${details}.open = true; [...document.querySelectorAll('label.row')].find((l) => l.textContent.startsWith('Loopback'))?.querySelector('input').click(); })()`);
  await evaluate(`document.querySelector('.ctl.talk').click()`);
  const since = Date.now() + 1000;
  await waitFor("the incoming stream's sound back at the gateway", async () => gateway.events.heard[1] > since, 20_000);
  console.log("The incoming stream's sound is heard (it comes back through Loopback)");

  // No swap, as with SRT: S changes nothing.
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyS', key: 's', windowsVirtualKeyCode: 83 });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyS', key: 's', windowsVirtualKeyCode: 83 });
  await sleep(1500);
  const after = await evaluate(pictures);
  if (after.big !== 720 || after.pip !== 360) throw new Error(`the pictures changed: ${JSON.stringify(after)}`);
  console.log('S changes nothing: the incoming stream stays big');
  if (ol.events.previewPosts !== 1 || ol.events.returnPosts !== 1) throw new Error('new sessions were opened');
  await evaluate(`document.querySelector('.ctl.talk').click()`);

  // ---- Control: the preview's connection is measured ----
  const ctl = new WebSocket(`${base.replace('http', 'ws')}/control?production=${prod.id}&key=pk`, { headers: { origin: base } });
  const healths = [];
  ctl.on('message', (d) => {
    const m = JSON.parse(String(d));
    if (m.type === 'health' && m.position === pos1.label) healths.push(m.health);
  });
  await new Promise((r, j) => (ctl.once('open', r), ctl.once('error', j)));
  const health = await waitFor('Control: incoming stream and PGM measured', async () =>
    healths.findLast((hl) => ['Incoming stream from EOLPC', 'PGM from EOLPC'].every((n) => hl.links.find((l) => l.name === n)?.grade === 'ok')), 15_000).catch((err) => {
    console.log(`health so far: ${JSON.stringify(healths.slice(-1))}`);
    throw err;
  });
  console.log(`Health: ${health.links.filter((l) => /EOLPC/.test(l.name)).map((l) => `${l.name} ${l.grade}`).join('; ')}`);
  ctl.close();

  // ---- Leaving closes the preview too ----
  await evaluate(`document.querySelector('.desk header button.danger').click()`);
  await waitFor('preview session deleted', async () => ol.events.previewDeletes >= 1, 10_000);
  console.log('Left: the preview session was deleted');

  // ---- The desk for two: one preview (commentator 1's guest), the source big ----
  const two = await linkFor(pos2, 'Ben');
  const one2 = await linkFor(pos1, 'Anna');
  const duo = new URL(`${base}/`);
  for (const [k, v] of Object.entries({
    duo: '1', invite: one2.invite.id, invite2: two.invite.id, src: prod.prepared.programInput, icp: prod.prepared.intercomProductionId,
    pos: pos1.label, pos2: pos2.label, name: 'Anna', name2: 'Ben', icl: pos1.intercomLineId, icl2: pos2.intercomLineId,
  })) duo.searchParams.set(k, v);
  duo.hash = new URLSearchParams({ c: one2.token, c2: two.token, t: one2.invite.token, t2: two.invite.token }).toString();
  const previewsBefore = ol.events.previewPosts;
  await cdp('Page.navigate', { url: duo.toString() });
  await waitFor('device lists filled', () => evaluate(`[...document.querySelectorAll('.duo-seats fieldset')].every((f) => f.querySelector('select')?.options.length > 0)`), 15_000);
  await evaluate(`(() => { const m = [...document.querySelectorAll('.duo-seats fieldset')].map((f) => f.querySelector('select')); if (m[1].options.length > 1 && m[0].value === m[1].value) m[1].selectedIndex = (m[0].selectedIndex + 1) % m[1].options.length; })()`);
  await waitFor('join enabled', () => evaluate(`!document.querySelector('button.primary.big').disabled`));
  await evaluate(`document.querySelector('button.primary.big').click()`);
  const duoPics = await waitFor('desk for two: source big, PGM in the PiP', async () => {
    const s = await evaluate(pictures);
    return s.big === 720 && s.pip === 360 && !s.extra.length ? s : null;
  }, 40_000).catch(async (err) => {
    console.error('Pictures:', JSON.stringify(await evaluate(pictures)));
    throw err;
  });
  await sleep(1500);
  console.log(`Desk for two: big ${duoPics.big} lines (source), PiP ${duoPics.pip} lines (PGM); previews opened: ${ol.events.previewPosts - previewsBefore}`);
  if (ol.events.previewPosts - previewsBefore !== 1) throw new Error('the desk for two should open one preview');
  await screenshot('eolpc-preview-duo.png');
  await evaluate(`document.querySelector('.desk header button.danger').click()`);

  ws.close();
  browser.kill();
  ic.close();
  ol.server.close();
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
  for (const [name, text] of Object.entries(logs)) fs.writeFileSync(path.join(OUT, `eolpc-preview-${name}.log`), text);
  process.exit(failed ? 1 : 0);
}
