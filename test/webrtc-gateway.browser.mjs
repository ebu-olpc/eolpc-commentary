#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * WebRTC gateway production end to end, in a real browser, on this computer:
 *
 *   gateway stand-in (test/fake-gateway.mjs) ──WHEP──► commentator page (headless Edge/Chrome)   incoming stream + PGM
 *   gateway stand-in ◄──WHIP── commentator page (fake microphone and camera)                      commentary
 *
 * The commentary server runs without EOLPC, against a fake intercom. A
 * production is planned on the producer API, a link made, the page opened and
 * joined. The gateway is on another port than the page, with a bearer token, so
 * CORS and the token are exercised as with a real gateway. Checks: the page plays
 * the incoming stream and the PGM, the test tone reaches the gateway within 1 s,
 * the chip and the producer list show it running, the page comes back by itself
 * after the gateway restarts, and leaving ends the sessions at the gateway.
 *
 *   npm run build && npm run test:webrtc-gateway [-- --keep]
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'webrtc-gateway-test-'));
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

  gateway = await startFakeGateway({ token: TOKEN, measure: true, levels: [1], log: (l) => (logs.gateway += `${l}\n`) });
  const ic = fakeIntercom().listen(icPort, '127.0.0.1');
  const base = `http://127.0.0.1:${serverPort}`;
  start('server', process.execPath, ['server/index.mjs'], {
    PORT: String(serverPort), DATA_DIR: tmp, PRODUCER_KEY: 'pk', EOLPC_URL: '', OSC_PAT: '', OSC_ACCESS_TOKEN: '',
    INTERCOM_URL: `http://127.0.0.1:${icPort}`, LIFECYCLE_TICK_MS: '500', NTP_SERVERS: 'off', PRODUCTIONS_DB_URL: '', OIDC_ISSUER: '',
  });
  await waitFor('server', async () => (await fetch(`${base}/healthz`)).ok);

  // Plan a WebRTC gateway production and make a link, as the producer page does.
  const P = { 'x-producer-key': 'pk', 'content-type': 'application/json' };
  const api = async (method, p, body) => {
    const r = await fetch(`${base}${p}`, { method, headers: P, body: body && JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${JSON.stringify(j)}`);
    return j;
  };
  await api('POST', '/producer-api/productions', {
    name: 'gateway_browser_test', positions: 1, startsAt: new Date().toISOString(), prepareHours: 1, transport: 'webrtc',
    webrtc: {
      input: { url: `${gateway.url}/whep/program`, token: TOKEN },
      pgm: { url: `${gateway.url}/whep/pgm`, token: TOKEN },
      outputs: [{ url: `${gateway.url}/whip/commentary/1`, token: TOKEN }],
      video: 'webcam',
    },
  });
  const prod = await waitFor('production prepared', async () => (await api('GET', '/producer-api/productions')).items.find((p) => p.status === 'prepared'));
  const pos = prod.prepared.positions[0];
  const tok = await api('POST', '/producer-api/commentator-token', { position: pos.label, productionId: prod.id, icp: prod.prepared.intercomProductionId, icl: pos.intercomLineId, expiresInS: 3600 });
  const link = `${base}/?webrtc=1&name=Tester&pos=${pos.label}&icp=${prod.prepared.intercomProductionId}&icl=${pos.intercomLineId}#c=${encodeURIComponent(tok.token)}`;

  // Open the page in a headless browser with a fake microphone and camera.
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

  await cdp('Page.navigate', { url: link });
  const summary = await waitFor('setup page shows the gateway', () => evaluate(`document.querySelector('.local-box')?.textContent.includes('nothing to install') && document.querySelector('.local-box').textContent`));
  console.log(`Setup: ${summary}`);
  await evaluate(`(() => { const c = [...document.querySelectorAll('label.row')].find((l) => l.textContent.includes('camera'))?.querySelector('input'); if (c) c.checked = true; })()`);
  await waitFor('join enabled', () => evaluate(`!document.querySelector('button.primary.big').disabled`));
  await evaluate(`document.querySelector('button.primary.big').click()`);
  console.log('Joined; waiting for the incoming stream…');

  const videoState = `(() => { const v = document.querySelector('.program video'); const s = v?.srcObject;
    return { w: v?.videoWidth, h: v?.videoHeight, paused: v?.paused,
      tracks: s ? s.getTracks().map((t) => t.kind + ':' + t.readyState) : null,
      overlay: document.querySelector('.overlay-msg')?.hidden ? '' : document.querySelector('.overlay-msg')?.textContent }; })()`;
  const playing = await waitFor('incoming stream playing in the page', async () => {
    const s = await evaluate(videoState);
    return s.w > 0 && !s.paused ? s : null;
  }, 40_000).catch(async (err) => {
    console.error('Video element:', JSON.stringify(await evaluate(videoState)));
    throw err;
  });
  console.log(`Page plays the incoming stream: ${playing.w}×${playing.h}, ${playing.tracks.join(' + ')}`);
  if (!playing.tracks.some((t) => t.startsWith('audio'))) throw new Error('the incoming stream has no sound');

  if (await evaluate(`document.querySelector('.program video.pip').hidden`)) await evaluate(`document.querySelector('.view-btn').click()`);
  const pip = await waitFor('PiP playing the PGM', () => evaluate(`(() => { const p = document.querySelector('.program video.pip'); return !p.hidden && p.videoWidth > 0 ? { h: p.videoHeight, own: p.srcObject !== document.querySelector('.program video').srcObject } : null; })()`), 40_000);
  console.log(`PiP: ${pip.own ? 'its own stream' : 'the same stream'}, ${pip.h} lines`);
  if (!pip.own || pip.h !== 360) throw new Error('the PiP does not show the PGM (360 lines, a stream of its own)');

  // TALK on with the page's test tone (a beep on every 10th second, timed at the gateway), and the clock over the picture.
  await evaluate(`document.querySelector('.ctl.talk').click()`);
  const details = `[...document.querySelectorAll('details')].find((d) => d.querySelector('summary')?.textContent === 'Connection details')`;
  await evaluate(`(() => { ${details}.open = true; [...document.querySelectorAll('label.row')].find((l) => l.textContent.includes('clock'))?.querySelector('input').click(); [...document.querySelectorAll('label.row')].find((l) => l.textContent.includes('test tone'))?.querySelector('input').click(); })()`);
  const measure = async (what) => {
    const seen = gateway.events.beeps.length;
    // Two beeps: the first after a (re)connect may be cut short.
    await waitFor(`two beeps at the gateway (${what})`, async () => gateway.events.beeps.length >= seen + 2, 40_000);
    const delay = gateway.events.beeps.at(-1);
    console.log(`Commentary delay, ${what}: ${delay.toFixed(2)} s (beeps: ${gateway.events.beeps.slice(seen).map((d) => d.toFixed(2)).join(', ')})`);
    if (delay > 1) throw new Error(`commentary delay ${delay} s (${what})`);
  };
  await measure('first connection');
  const chip = await waitFor('WebRTC chip green', () => evaluate(`document.querySelector('.chips .chip')?.className.includes('ok') && document.querySelector('.chips .chip').title`));
  console.log(`Chip: ${chip}`);
  const desk = await waitFor('producer sees the production running', async () => {
    const d = (await api('GET', '/producer-api/productions')).desks?.[prod.id];
    return d?.running.includes(pos.label) ? d : null;
  });
  console.log(`Producer page: running at ${desk.running.join(', ')}`);

  // The producer's Control: connection health measured by the page from its real WebRTC connections.
  const ctl = new WebSocket(`${base.replace('http', 'ws')}/control?production=${prod.id}&key=pk`, { headers: { origin: base } });
  const healths = [];
  ctl.on('message', (d) => {
    const m = JSON.parse(String(d));
    if (m.type === 'health' && m.position === pos.label) healths.push({ at: Date.now(), ...m.health });
  });
  await new Promise((r, j) => (ctl.once('open', r), ctl.once('error', j)));
  const legOf = (hl, n) => hl.links.find((l) => l.name === n);
  const healthy = await waitFor('connection health: all legs measured and fine', async () =>
    healths.findLast((hl) => ['Incoming stream (WebRTC)', 'PGM (WebRTC)', 'Commentary out (WebRTC)'].every((n) => legOf(hl, n)?.grade === 'ok' && legOf(hl, n).rttMs !== undefined && legOf(hl, n).lossPct !== undefined)), 10_000).catch((err) => {
    console.log(`health so far: ${JSON.stringify(healths.slice(-2))}`);
    throw err;
  });
  console.log(`Health: ${healthy.links.map((l) => `${l.name} ${l.grade} (${l.rttMs ?? '-'} ms, ${l.lossPct ?? '-'} % lost, jitter ${l.jitterMs ?? '-'} ms)`).join('; ')}`);
  const status = (await api('GET', '/producer-api/productions')).items.find((p) => p.id === prod.id);
  if (status.transport !== 'webrtc') throw new Error('production lost its transport');
  await sleep(2500);
  console.log(`--- Connection details ---\n${await evaluate(`${details}.querySelector('pre').textContent`)}\n---`);
  fs.writeFileSync(path.join(OUT, 'webrtc-gateway-desk.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

  // The gateway restarts: every leg must come back by itself (the WHIP republish replaces the old session).
  const posts = { ...gateway.events.posts };
  const frameCount = `document.querySelector('.program video')?.getVideoPlaybackQuality().totalVideoFrames ?? 0`;
  gateway.restartMedia();
  const dropped = Date.now();
  await waitFor('page notices the gateway is gone', () => evaluate(`document.querySelector('.chips .chip').title.includes('reconnecting')`), 30_000);
  console.log(`Gateway restarted: page shows "reconnecting" after ${((Date.now() - dropped) / 1000).toFixed(1)} s`);
  await waitFor('all legs running again', () => evaluate(`/incoming running, PGM running, commentary running/.test(document.querySelector('.chips .chip').title)`), 60_000);
  const before = await evaluate(frameCount);
  await waitFor('picture moving again', async () => (await evaluate(frameCount)) > before + 25, 20_000);
  console.log(`Back: all legs running ${((Date.now() - dropped) / 1000).toFixed(1)} s after the restart (new sessions: program ${gateway.events.posts.program - posts.program}, PGM ${gateway.events.posts.pgm - posts.pgm}, commentary ${gateway.events.posts.commentary - posts.commentary})`);
  // Control saw the drop (a leg red) and sees it fine again.
  const broken = healths.find((hl) => hl.at > dropped && hl.links.some((l) => l.name === 'Incoming stream (WebRTC)' && l.grade === 'bad'));
  if (!broken) throw new Error(`Control never showed the incoming stream broken: ${JSON.stringify(healths.filter((hl) => hl.at > dropped).slice(0, 3))}`);
  await waitFor('Control shows every leg fine again', async () => {
    const hl = healths.at(-1);
    return ['Incoming stream (WebRTC)', 'Commentary out (WebRTC)'].every((n) => legOf(hl, n)?.grade === 'ok');
  }, 15_000);
  const brokenLeg = legOf(broken, 'Incoming stream (WebRTC)');
  console.log(`Health during the restart: incoming "${brokenLeg.state}${brokenLeg.note ? `, ${brokenLeg.note}` : ''}" (red), then fine again`);
  ctl.close();
  await measure('after the gateway restart');

  // Loopback: the incoming stream's sound (the stand-in's 440 Hz tone, never silent) goes back as the
  // commentary instead of the test tone; with TALK off nothing goes out.
  await evaluate(`[...document.querySelectorAll('label.row')].find((l) => l.textContent.startsWith('Loopback'))?.querySelector('input').click()`);
  const toneOff = await evaluate(`![...document.querySelectorAll('label.row')].find((l) => l.textContent.includes('test tone'))?.querySelector('input').checked`);
  if (!toneOff) throw new Error('Loopback did not turn the test tone off');
  const loopFrom = Date.now() + 1500;
  await waitFor('the incoming stream back at the gateway (loopback)', async () => gateway.events.heard[1] > loopFrom, 20_000);
  await evaluate(`document.querySelector('.ctl.talk').click()`);
  await sleep(1500);
  const offAir = Date.now();
  await sleep(3000);
  if (gateway.events.heard[1] > offAir) throw new Error('the loopback went out with TALK off');
  console.log('Loopback: the incoming stream returns as the commentary while TALK is on, and stops with TALK off');

  // Leaving ends the sessions at the gateway (DELETE on each Location).
  const deletes = gateway.events.deletes;
  await evaluate(`document.querySelector('.desk header button.danger').click()`);
  await waitFor('sessions deleted at the gateway', async () => gateway.events.deletes >= deletes + 3, 10_000);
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
  for (const [name, text] of Object.entries(logs)) fs.writeFileSync(path.join(OUT, `webrtc-gateway-${name}.log`), text);
  process.exit(failed ? 1 : 0);
}
