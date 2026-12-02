#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Local SRT end to end, in a real browser, on this computer:
 *
 *   test source (vMix stand-in) ──SRT──► Local commentary ──WebRTC──► commentator page (headless Edge/Chrome)
 *   test source ◄──SRT── Local commentary ◄──WebRTC── commentator page (fake microphone and camera)
 *
 * The commentary server runs without EOLPC, against a fake intercom. A
 * production is planned on the producer API, a link made, the page opened and
 * joined. Checks: the page plays the program, the commentary arrives at the
 * test source, the SRT state shows on the page. A screenshot (with this
 * computer's clock over the picture and the source's clock in it) is saved.
 *
 *   npm run build && npm run test:local-srt [-- --hevc] [-- --keep] [-- --packaged <program file>]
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
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HELPER_PORT = 8940;
const tmp =fs.mkdtempSync(path.join(os.tmpdir(), 'local-srt-test-'));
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
  const [serverPort, icPort, progPort, commPort, pgmPort, pgmSink] = await Promise.all([freePort(), freePort(), freePort(), freePort(), freePort(), freePort()]);
  // Its own Local commentary on 8940 (+4), so one running on 8930 is left alone.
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
  const sourceArgs = ['local-commentary/test-source.mjs', '--measure', '--measure-video', '--program-port', String(progPort), '--commentary-port', String(commPort), ...(args.includes('--hevc') ? ['--hevc'] : [])];
  // --late-receiver: the commentary receiver drops packets for its first 12 s, like a
  // firewall in front of a receiver that is not listening yet.
  let source = start('source', process.execPath, [...sourceArgs, ...(args.includes('--late-receiver') ? ['--commentary-after', '12'] : [])]);
  // A second test source as the PGM (its commentary receiver waits on a port nobody sends to).
  start('pgm', process.execPath, ['local-commentary/test-source.mjs', '--program-port', String(pgmPort), '--commentary-port', String(pgmSink)]);
  const helperEnv = { LOCAL_COMMENTARY_DATA: path.join(tmp, 'helper'), LOCAL_COMMENTARY_PORT: String(HELPER_PORT) };
  // --packaged <file>: the single program file (npm run local-commentary:package) instead of
  // helper.mjs, run as its installed copy (installing first would leave a waiting parent process).
  const packaged = args.includes('--packaged') ? path.resolve(args[args.indexOf('--packaged') + 1]) : null;
  if (packaged) {
    const app = path.join(helperEnv.LOCAL_COMMENTARY_DATA, 'app');
    const installed = path.join(app, process.platform === 'win32' ? 'LocalCommentary.exe' : 'local-commentary');
    fs.mkdirSync(path.join(app, 'bin'), { recursive: true });
    fs.copyFileSync(packaged, installed);
    // Reuse the MediaMTX already fetched for helper.mjs rather than downloading it again.
    const mtx = process.platform === 'win32' ? 'mediamtx.exe' : 'mediamtx';
    if (fs.existsSync(path.join(ROOT, 'local-commentary', 'bin', mtx))) fs.copyFileSync(path.join(ROOT, 'local-commentary', 'bin', mtx), path.join(app, 'bin', mtx));
    start('helper', installed, [], { ...helperEnv, LOCAL_COMMENTARY_NO_LINK: '1' });
  } else {
    start('helper', process.execPath, ['local-commentary/helper.mjs'], helperEnv);
  }
  await waitFor('server', async () => (await fetch(`${base}/healthz`)).ok);
  const health = await waitFor('Local commentary ready', async () => {
    const h = await (await fetch(`http://127.0.0.1:${HELPER_PORT}/health`)).json();
    return h.ready ? h : null;
  }, 120_000);
  if (packaged) console.log(`Packaged Local commentary ${health.version}`);
  console.log(`Local commentary ready (encoder ${health.encoder})`);

  // Plan an SRT production and make a link, as the producer page does.
  const P = { 'x-producer-key': 'pk', 'content-type': 'application/json' };
  const api = async (method, p, body) => {
    const r = await fetch(`${base}${p}`, { method, headers: P, body: body && JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${JSON.stringify(j)}`);
    return j;
  };
  await api('POST', '/producer-api/productions', {
    name: 'srt_browser_test', positions: 1, startsAt: new Date().toISOString(), prepareHours: 1, transport: 'srt',
    srt: {
      input: { mode: 'caller', host: '127.0.0.1', port: progPort, latency: 200 },
      pgm: { mode: 'caller', host: '127.0.0.1', port: pgmPort, latency: 200 },
      outputs: [{ mode: 'caller', host: '127.0.0.1', port: commPort, latency: 200 }],
      preview: '720p', video: 'webcam', lanWebrtc: true,
    },
  });
  const prod = await waitFor('production prepared', async () => (await api('GET', '/producer-api/productions')).items.find((p) => p.status === 'prepared'));
  const pos = prod.prepared.positions[0];
  const tok = await api('POST', '/producer-api/commentator-token', { position: pos.label, productionId: prod.id, icp: prod.prepared.intercomProductionId, icl: pos.intercomLineId, expiresInS: 3600 });
  const link = `${base}/?local=1&lcport=${HELPER_PORT}&name=Tester&pos=${pos.label}&icp=${prod.prepared.intercomProductionId}&icl=${pos.intercomLineId}#c=${encodeURIComponent(tok.token)}`;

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
  await waitFor('setup page shows Local commentary running', () => evaluate(`document.querySelector('.local-box')?.textContent.includes('is running')`));
  await evaluate(`(() => { const c = [...document.querySelectorAll('label.row')].find((l) => l.textContent.includes('camera'))?.querySelector('input'); if (c) c.checked = true; })()`);
  await waitFor('join enabled', () => evaluate(`!document.querySelector('button.primary.big').disabled`));
  await evaluate(`document.querySelector('button.primary.big').click()`);
  console.log('Joined; waiting for the program…');

  const videoState = `(() => { const v = document.querySelector('.program video'); const s = v?.srcObject;
    return { w: v?.videoWidth, h: v?.videoHeight, paused: v?.paused, readyState: v?.readyState, error: v?.error?.message,
      tracks: s ? s.getTracks().map((t) => t.kind + ':' + t.readyState + (t.muted ? ':muted' : '')) : null,
      overlay: document.querySelector('.overlay-msg')?.hidden ? '' : document.querySelector('.overlay-msg')?.textContent }; })()`;
  const playing = await waitFor('program playing in the page', async () => {
    const s = await evaluate(videoState);
    return s.w > 0 && !s.paused ? s : null;
  }, 40_000).catch(async (err) => {
    console.error('Video element:', JSON.stringify(await evaluate(videoState)));
    throw err;
  });
  console.log(`Page plays the program: ${playing.w}×${playing.h}`);

  // Picture-in-picture (P) and fullscreen (F), as real key presses.
  const press = async (code, key) => {
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', code, key, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', code, key, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) });
  };
  const pipWasOn = await evaluate(`!document.querySelector('.program video.pip').hidden`);
  if (!pipWasOn) await press('KeyP', 'p');
  const pip = await waitFor('PiP playing', () => evaluate(`(() => { const p = document.querySelector('.program video.pip'); return !p.hidden && p.videoWidth > 0 ? { w: p.getBoundingClientRect().width, main: document.querySelector('.program video').getBoundingClientRect().width, h: p.videoHeight, own: p.srcObject !== document.querySelector('.program video').srcObject } : null; })()`), 40_000);
  console.log(`PiP: ${Math.round(pip.w)} px wide over a ${Math.round(pip.main)} px picture; ${pip.own ? 'its own stream' : 'the same stream'}, ${pip.h} lines`);
  if (!pip.own || pip.h > 360) throw new Error('the PiP does not show the PGM feed (360p, a stream of its own)');
  await press('KeyF', 'f');
  await waitFor('fullscreen', () => evaluate(`document.fullscreenElement?.classList.contains('program')`));
  console.log(`Fullscreen: on (button says "${await evaluate(`[...document.querySelectorAll('.view-btn')].at(-1).textContent`)}")`);
  await sleep(500);
  fs.writeFileSync(path.join(process.env.SCREENSHOT_DIR ?? os.tmpdir(), 'local-srt-fullscreen-pip.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await press('KeyF', 'f');
  await waitFor('fullscreen off', async () => !(await evaluate(`!!document.fullscreenElement`)));
  // TALK on with the page's test tone (a beep on every 10th second, timed by the test source), and the clock over the picture.
  await evaluate(`document.querySelector('.ctl.talk').click()`);
  await evaluate(`(() => { document.querySelector('.panel details:last-of-type').open = true; const c = [...document.querySelectorAll('label.row')].find((l) => l.textContent.includes('clock'))?.querySelector('input'); c.click(); [...document.querySelectorAll('label.row')].find((l) => l.textContent.includes('test tone'))?.querySelector('input').click(); })()`);
  const beepDelays = () => [...logs.source.matchAll(/beep delay ([\d.]+) s/g)].map((m) => Number(m[1]));
  const measure = async (what) => {
    const seen = beepDelays().length;
    // Two beeps: the first after a (re)connect may be cut short.
    await waitFor(`two beeps (${what})`, async () => beepDelays().length >= seen + 2, 40_000);
    const delay = beepDelays().at(-1);
    console.log(`Commentary delay, ${what}: ${delay.toFixed(2)} s (beeps: ${beepDelays().slice(seen).join(', ')})`);
    if (delay > 1) throw new Error(`commentary delay ${delay} s (${what})`);
    // The test picture's flashes, at the same moments.
    const flashes = [...logs.source.matchAll(/picture delay ([\d.]+) s/g)].slice(-2);
    console.log(`Picture delay, ${what}: ${flashes.length ? flashes.map((m) => `${m[1]} s`).join(', ') : 'no flashes seen'}`);
  };
  await measure('receiver listening from the start');
  const chip = await waitFor('SRT chip green', () => evaluate(`document.querySelector('.chips .chip')?.className.includes('ok') && document.querySelector('.chips .chip').title`));
  console.log(`SRT chip: ${chip}`);
  const desk = await waitFor('producer sees the production running', async () => {
    const d = (await api('GET', '/producer-api/productions')).desks?.[prod.id];
    return d?.running.includes(pos.label) ? d : null;
  });
  console.log(`Producer page: running at ${desk.running.join(', ')}`);

  // The commentary as WebRTC on the LAN: the producer page gets the address, and
  // another tab plays it through the LAN address (as an OBS Browser Source would).
  const lanUrls = await waitFor('LAN WebRTC address on the producer page', async () => (await api('GET', '/producer-api/productions')).desks?.[prod.id]?.webrtc?.[pos.label]);
  console.log(`LAN WebRTC: ${lanUrls.join('  ')}`);
  const tab = await cdp('Target.createTarget', { url: lanUrls[0] });
  const tabInfo = (await (await fetch(`http://127.0.0.1:${new URL(devtools).port}/json`)).json()).find((t) => t.id === tab.targetId);
  const tabWs = new WebSocket(tabInfo.webSocketDebuggerUrl);
  await new Promise((r) => tabWs.on('open', r));
  const tabEval = (expression) =>
    new Promise((resolve) => {
      const onMsg = (d) => {
        const m = JSON.parse(d);
        if (m.id !== 1) return;
        tabWs.off('message', onMsg);
        resolve(m.result?.result?.value);
      };
      tabWs.on('message', onMsg);
      tabWs.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });
  const lanPlaying = await waitFor('LAN WebRTC playing in another tab', async () => {
    const s = await tabEval(`JSON.stringify({ w: v.videoWidth, tracks: v.srcObject?.getTracks().map((t) => t.kind) })`);
    const j = s && JSON.parse(s);
    return j?.w > 0 ? j : null;
  }, 20_000);
  console.log(`LAN WebRTC plays in another tab: ${lanPlaying.w} px wide, ${lanPlaying.tracks.join(' + ')}`);
  tabWs.close();
  await cdp('Target.closeTarget', { targetId: tab.targetId });
  await sleep(3000);
  const stats = await evaluate(`(async () => { const v = document.querySelector('.program video'); const s = { frames: v.getVideoPlaybackQuality().totalVideoFrames, dropped: v.getVideoPlaybackQuality().droppedVideoFrames }; return { ...s, diag: document.querySelector('.panel details:last-of-type pre').textContent }; })()`);
  console.log(`Frames shown: ${stats.frames} (dropped ${stats.dropped})\n--- Connection details ---\n${stats.diag}\n---`);
  // The SRT link drops (production restarts): the picture must come back by itself.
  const frameCount = `document.querySelector('.program video')?.getVideoPlaybackQuality().totalVideoFrames ?? 0`;
  source.kill();
  const dropped = Date.now();
  await waitFor('incoming SRT reconnecting', () => evaluate(`document.querySelector('.chips .chip').title.includes('incoming reconnecting')`), 30_000);
  console.log(`SRT dropped: page shows "reconnecting" after ${((Date.now() - dropped) / 1000).toFixed(1)} s`);
  // Back, but the commentary receiver listens only 8 s later (OBS not ready yet).
  source = start('source', process.execPath, [...sourceArgs, '--commentary-after', '8']);
  const restarted = Date.now();
  await waitFor('incoming SRT running again', () => evaluate(`document.querySelector('.chips .chip').title.includes('incoming running')`), 30_000);
  const before = await evaluate(frameCount);
  await waitFor('picture back in the page', async () => (await evaluate(frameCount)) > before + 25 || ((await evaluate(videoState)).w > 0 && (await evaluate(frameCount)) < before), 30_000);
  console.log(`Source back: picture playing again ${((Date.now() - restarted) / 1000).toFixed(1)} s after the source restarted`);
  await measure('receiver listening 8 s late');
  await sleep(2000);

  const shot = await cdp('Page.captureScreenshot', { format: 'png' });
  const shotFile = path.join(process.env.SCREENSHOT_DIR ?? os.tmpdir(), 'local-srt-desk.png');
  fs.writeFileSync(shotFile, Buffer.from(shot.data, 'base64'));
  console.log(`Screenshot: ${shotFile} (page clock top right, source clock in the picture: the difference is the delay)`);

  // Leaving stops the session in Local commentary.
  await evaluate(`document.querySelector('.desk header button.danger').click()`);
  await waitFor('session stopped', async () => !(await (await fetch(`http://127.0.0.1:${HELPER_PORT}/health`)).json()).busy);
  console.log('Left: Local commentary session stopped.');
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
    fs.writeFileSync(path.join(process.env.SCREENSHOT_DIR ?? os.tmpdir(), `local-srt-${name}.log`), text);
    // Repeated retries are shown once.
    const lines = text.trim().split('\n').filter((l, i, all) => l.replace(/^\d\d:\d\d:\d\d /, '') !== all[i - 1]?.replace(/^\d\d:\d\d:\d\d /, ''));
    console.error(`\n--- ${name} log (last lines) ---\n${lines.slice(-25).join('\n')}`);
  }
} finally {
  if (!args.includes('--keep')) {
    procs.forEach((p) => p.kill());
    await sleep(1500);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
  // Full logs next to the screenshot, pass or fail.
  for (const [name, text] of Object.entries(logs)) fs.writeFileSync(path.join(process.env.SCREENSHOT_DIR ?? os.tmpdir(), `local-srt-${name}.log`), text);
  process.exit(failed ? 1 : 0);
}
