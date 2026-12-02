// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * End-to-end test of the server: productions, life cycle, activation, links
 * and the Companion bridge, against fake EOLPC and intercom-manager
 * servers. Nothing reaches the real services.
 *
 *   npm test                 file store (productions.json in a temp folder)
 *   npm run test:couchdb     also against a throwaway database in the CouchDB
 *                            from .env (PRODUCTIONS_DB_URL/_USER/_PASSWORD);
 *                            the database is deleted afterwards
 */
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOUR = 3_600_000;
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readDotEnv() {
  try {
    return Object.fromEntries(
      fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)
        .filter((l) => /^[A-Z_]+=/.test(l))
        .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
    );
  } catch {
    return {};
  }
}

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** In-memory EOLPC + intercom-manager, enough for the server's calls. */
function fakeUpstream() {
  const state = {
    ol: [
      // An existing production the setup must reuse without overwriting.
      { _id: 'ol-reused', name: 'reused_show', status: 'inactive', sources: [{ sourceId: 'src-other', mixerInput: 'video_in_0' }], values: { num_pips: '0', bitrate: 1234 }, createdAt: '2026-01-01' },
    ],
    ic: [],
    icNext: 1,
    /** Fail this many reads of single intercom productions (a setup failing after it created one). */
    failIcGet: 0,
  };
  const { ol, ic } = state;
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const b = body ? JSON.parse(body) : undefined;
    const p = new URL(req.url, 'http://x').pathname;
    const send = (s, o) => {
      res.writeHead(s, { 'content-type': 'application/json' });
      res.end(o === undefined ? '' : JSON.stringify(o));
    };
    let m;
    if (req.method === 'GET' && p === '/api/v1/productions') return send(200, ol);
    if (req.method === 'POST' && p === '/api/v1/productions') {
      const x = { _id: `ol-${ol.length + 1}-${b.name}`, name: b.name, status: 'inactive', sources: [], graphics: [], createdAt: new Date().toISOString() };
      ol.push(x);
      return send(201, x);
    }
    if ((m = p.match(/^\/api\/v1\/productions\/([\w-]+)$/))) {
      const i = ol.findIndex((x) => x._id === m[1]);
      if (i < 0) return send(404, { error: 'nope' });
      if (req.method === 'GET') return send(200, ol[i]);
      if (req.method === 'PATCH') return (ol[i] = { ...ol[i], ...b }), send(200, ol[i]);
      if (req.method === 'DELETE') return ol.splice(i, 1), send(204);
    }
    if ((m = p.match(/^\/api\/v1\/productions\/([\w-]+)\/activate$/))) {
      const x = ol.find((y) => y._id === m[1]);
      if (!x) return send(404, {});
      x.status = 'active';
      x.activations = (x.activations ?? 0) + 1;
      return send(200, {});
    }
    if ((m = p.match(/^\/api\/v1\/productions\/([\w-]+)\/deactivate$/))) {
      const x = ol.find((y) => y._id === m[1]);
      if (!x) return send(404, {});
      x.status = 'inactive';
      x.deactivations = (x.deactivations ?? 0) + 1;
      return send(200, {});
    }
    if (req.method === 'DELETE' && (m = p.match(/^\/api\/v1\/productions\/([\w-]+)\/sources\/([\w-]+)$/))) {
      const x = ol.find((y) => y._id === m[1]);
      if (!x?.sources.some((s) => s.mixerInput === m[2])) return send(404, {});
      x.sources = x.sources.filter((s) => s.mixerInput !== m[2]);
      return send(204);
    }
    if ((m = p.match(/^\/api\/v1\/productions\/([\w-]+)\/sources$/))) {
      // Like EOLPC: an occupied mixerInput is replaced; commentatorPreview only on SRT/EFP/clip sources.
      const x = ol.find((y) => y._id === m[1]);
      if (b.commentatorPreview && /^(html|Whip)/.test(b.sourceId)) return send(400, { error: 'commentatorPreview is only supported on SRT, EFP and clip sources' });
      x.sources = x.sources.filter((s) => s.mixerInput !== b.mixerInput).concat(b);
      return send(201, b);
    }
    if ((m = p.match(/^\/api\/v1\/productions\/([\w-]+)\/graphics$/))) {
      const x = ol.find((y) => y._id === m[1]);
      (x.graphicAssignments ??= []).push(b);
      return send(201, b);
    }
    if (p === '/api/v1/productionlist') return send(200, { productions: ic, totalItems: ic.length });
    if (req.method === 'POST' && p === '/api/v1/production') {
      const x = { productionId: String(state.icNext++), name: b.name, lines: b.lines.map((l, i) => ({ id: String(i + 1), name: l.name })) };
      ic.push(x);
      return send(201, { productionId: x.productionId });
    }
    if ((m = p.match(/^\/api\/v1\/production\/(\d+)\/line$/))) {
      const x = ic.find((y) => y.productionId === m[1]);
      x.lines.push({ id: String(Math.max(0, ...x.lines.map((l) => Number(l.id))) + 1), name: b.name });
      return send(201, {});
    }
    if (req.method === 'DELETE' && (m = p.match(/^\/api\/v1\/production\/(\d+)\/line\/(\d+)$/))) {
      const x = ic.find((y) => y.productionId === m[1]);
      if (!x?.lines.some((l) => l.id === m[2])) return send(500, 'Failed to delete line');
      x.lines = x.lines.filter((l) => l.id !== m[2]);
      return send(200, 'Deleted');
    }
    if ((m = p.match(/^\/api\/v1\/production\/(\d+)$/))) {
      const i = ic.findIndex((y) => y.productionId === m[1]);
      // Like intercom-manager: 500, not 404, for an id it does not have.
      if (i < 0) return send(500, req.method === 'DELETE' ? 'Failed to delete production' : 'Failed to get productions');
      if (req.method === 'DELETE') return ic.splice(i, 1), send(200, 'Deleted');
      if (state.failIcGet > 0) return state.failIcGet--, send(500, 'Failed to get productions');
      return send(200, ic[i]);
    }
    send(404, { error: `fake: ${p}` });
  });
  return { server, ol, ic, state };
}

const dotEnv = readDotEnv();
const couchConfigured = !!dotEnv.PRODUCTIONS_DB_URL;
// `npm run test:couchdb` (npm names the script in npm_lifecycle_event), or E2E_COUCHDB=1.
const withCouch = process.env.E2E_COUCHDB === '1' || process.env.npm_lifecycle_event === 'test:couchdb';
const modes = withCouch ? ['file', 'couchdb'] : ['file'];

describe.each(modes)('server end-to-end (%s store)', (mode) => {
  if (mode === 'couchdb' && !couchConfigured) {
    test.skip('PRODUCTIONS_DB_URL not set in .env', () => {});
    return;
  }

  const DB = `commentary_productions_test_${process.pid}`;
  let fake, base, port, dataDir, srv;
  let log = '';
  const P = { 'x-producer-key': 'pk', 'content-type': 'application/json' };

  const start = async () => {
    srv = spawn(process.execPath, ['server/index.mjs'], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        EOLPC_URL: `http://127.0.0.1:${fake.port}`,
        INTERCOM_URL: `http://127.0.0.1:${fake.port}`,
        PRODUCER_KEY: 'pk',
        BRIDGE_TOKEN: 'bt',
        PORT: String(port),
        DATA_DIR: dataDir,
        LIFECYCLE_TICK_MS: '300', NTP_SERVERS: 'off',
        PRODUCTION_RETENTION_DAYS: '7',
        ...(mode === 'couchdb'
          ? {
              PRODUCTIONS_DB_URL: dotEnv.PRODUCTIONS_DB_URL,
              PRODUCTIONS_DB_USER: dotEnv.PRODUCTIONS_DB_USER,
              PRODUCTIONS_DB_PASSWORD: dotEnv.PRODUCTIONS_DB_PASSWORD,
              PRODUCTIONS_DB_NAME: DB,
            }
          : {}),
      },
    });
    srv.stdout.on('data', (d) => (log += d));
    srv.stderr.on('data', (d) => (log += d));
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(`${base}/healthz`)).ok) return;
      } catch { /* not up yet */ }
      await sleep(100);
    }
    throw new Error(`server did not start\n${log}`);
  };
  const stop = () =>
    new Promise((r) => {
      if (!srv || srv.exitCode !== null) return r();
      srv.once('exit', r);
      srv.kill();
    });

  const api = async (method, p, body, headers = P) => {
    const r = await fetch(`${base}${p}`, { method, headers, body: body && JSON.stringify(body) });
    const t = await r.text();
    let j;
    try {
      j = JSON.parse(t);
    } catch {
      j = t;
    }
    return { status: r.status, body: j };
  };
  const list = async () => (await api('GET', '/producer-api/productions')).body;
  const get = async (name) => (await list()).items.find((p) => p.name === name);
  const waitFor = async (what, fn, ms = 8000) => {
    for (let t = 0; t < ms; t += 100) {
      const v = await fn();
      if (v) return v;
      await sleep(100);
    }
    throw new Error(`timed out waiting for ${what}\n${log}`);
  };
  const waitStatus = (name, status) =>
    waitFor(`${name} ${status}`, async () => {
      const l = await list();
      const p = l.items.find((x) => x.name === name);
      return p?.status === status && !l.preparing.includes(p.id) ? p : null;
    });
  const preset = (name, extra = {}) => ({
    name, positions: 2, linePrefix: '', startsAt: iso(HOUR), prepareHours: 24,
    content: { sources: ['src-main'], clips: [], graphics: [], pips: 0 }, ...extra,
  });
  const connect = (url) =>
    new Promise((res, rej) => {
      const ws = new WebSocket(url);
      ws.on('open', () => res(ws));
      ws.on('error', rej);
    });

  beforeAll(async () => {
    const f = fakeUpstream();
    fake = { ...f, port: await freePort() };
    await new Promise((r) => f.server.listen(fake.port, '127.0.0.1', r));
    port = await freePort();
    base = `http://127.0.0.1:${port}`;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commentary-e2e-'));
    await start();
  }, 30_000);

  afterAll(async () => {
    await stop();
    fake?.server.close();
    if (mode === 'couchdb') {
      const auth = `Basic ${Buffer.from(`${dotEnv.PRODUCTIONS_DB_USER}:${dotEnv.PRODUCTIONS_DB_PASSWORD}`).toString('base64')}`;
      await fetch(`${dotEnv.PRODUCTIONS_DB_URL.replace(/\/+$/, '')}/${DB}`, { method: 'DELETE', headers: { authorization: auth } }).catch(() => {});
    }
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test('plan, prepare, link, activate and delete productions', async () => {
    const { ol, ic } = fake;
    expect((await list()).store).toBe(mode === 'couchdb' ? 'couchdb' : 'file');

    // ---- validation ----
    expect((await api('POST', '/producer-api/productions', preset('no_source', { content: { sources: [] } }))).status).toBe(400);
    expect((await api('POST', '/producer-api/productions', preset('no_date', { startsAt: '' }))).status).toBe(400);
    expect((await api('POST', '/producer-api/productions', preset('too_many', { positions: 4, content: { sources: Array.from({ length: 13 }, (_, i) => `s${i}`) } }))).status).toBe(400);
    expect((await api('POST', '/producer-api/productions', preset('bad pips', { content: { sources: ['a'], pips: 5 } }))).status).toBe(400);

    // ---- A: due now → prepared automatically, with its content ----
    const created = await api('POST', '/producer-api/productions', preset('show_a', {
      commentators: ['Anna', 'Bo'],
      content: { sources: ['src-main', 'src-b'], clips: ['clip-1'], graphics: ['gfx-1'], pips: 2 },
    }));
    expect(created.status).toBe(201);
    let A = await waitStatus('show_a', 'prepared');
    const olA = ol.find((x) => x.name === 'show_a');
    const at = (input) => olA.sources.find((s) => s.mixerInput === input)?.sourceId;
    expect([at('video_in_15'), at('video_in_14')]).toEqual(['Whip', 'Whip']);
    expect([at('video_in_0'), at('video_in_1'), at('video_in_2')]).toEqual(['src-main', 'src-b', 'clip-1']);
    expect(olA.graphicAssignments).toEqual([{ graphicId: 'gfx-1', dskInput: 'dsk_in_0' }]);
    expect(olA.values.num_pips).toBe('2');
    expect(olA.values.pgm_resolution).toBe('1920x1080'); // Studio defaults filled in
    expect(A.prepared.created).toEqual({ openLive: true, intercom: true });
    expect(A.prepared.positions.map((p) => p.label)).toEqual(['commentator1', 'commentator2']);
    // The main source gets the commentator preview (default on); nothing else does.
    expect(olA.sources.filter((s) => s.commentatorPreview).map((s) => s.mixerInput)).toEqual(['video_in_0']);
    expect(A.prepared).toMatchObject({ programInput: 'video_in_0', preview: true });
    expect(A.sourcePreview).toBe(true);

    // ---- Commentator preview off; on a source EOLPC has no preview for: a warning, not a failure ----
    await api('POST', '/producer-api/productions', preset('no_preview', { positions: 1, sourcePreview: false }));
    const NP = await waitStatus('no_preview', 'prepared');
    expect(NP.sourcePreview).toBe(false);
    expect(NP.prepared.preview).toBe(false);
    expect(ol.find((x) => x.name === 'no_preview').sources.some((s) => s.commentatorPreview)).toBe(false);
    // Turned on later: saving runs the setup again and flags it.
    expect((await api('PUT', `/producer-api/productions/${NP.id}`, { ...NP, sourcePreview: true })).status).toBe(200);
    await waitFor('preview added', async () => (await get('no_preview'))?.prepared?.preview === true);
    expect(ol.find((x) => x.name === 'no_preview').sources.find((s) => s.mixerInput === 'video_in_0')).toMatchObject({ sourceId: 'src-main', commentatorPreview: true });
    expect((await api('DELETE', `/producer-api/productions/${NP.id}`)).status).toBe(200);
    await api('POST', '/producer-api/productions', preset('html_main', { positions: 1, content: { sources: ['html-page'] } }));
    const HM = await waitStatus('html_main', 'prepared');
    expect(HM.prepared.preview).toBe(false);
    expect(HM.prepared.warnings.join(' ')).toMatch(/cannot have a commentator preview/);
    expect(ol.find((x) => x.name === 'html_main').sources.find((s) => s.mixerInput === 'video_in_0')?.sourceId).toBe('html-page');
    expect((await api('DELETE', `/producer-api/productions/${HM.id}`)).status).toBe(200);

    // ---- B: far ahead → draft until "Prepare now" ----
    await api('POST', '/producer-api/productions', preset('show_b', { startsAt: iso(5 * 24 * HOUR), positions: 1 }));
    await sleep(800);
    expect((await get('show_b')).status).toBe('draft');
    expect((await api('POST', `/producer-api/productions/${(await get('show_b')).id}/prepare`)).status).toBe(200);
    const B = await waitStatus('show_b', 'prepared');

    // ---- C: reuses an existing EOLPC production; nothing replaced, values merged ----
    await api('POST', '/producer-api/productions', preset('reused_show', { positions: 1, content: { sources: ['src-main'], pips: 1 } }));
    const C = await waitStatus('reused_show', 'prepared');
    const olC = ol.find((x) => x.name === 'reused_show');
    expect(olC.sources.find((s) => s.mixerInput === 'video_in_0').sourceId).toBe('src-other');
    expect(olC.sources.find((s) => s.mixerInput === 'video_in_1').sourceId).toBe('src-main');
    expect(olC.values).toMatchObject({ bitrate: 1234, num_pips: '1' });
    expect(C.prepared.created.openLive).toBe(false);
    expect((await api('DELETE', `/producer-api/productions/${C.id}`)).status).toBe(200);
    expect(ol.some((x) => x.name === 'reused_show')).toBe(true); // reused: kept
    expect(ic.some((x) => x.name === 'reused_show')).toBe(false); // created: deleted

    // ---- links and Companion; two productions with the same position name ----
    const link = async (p, pos, icl) =>
      (await api('POST', '/producer-api/commentator-token', {
        position: pos, productionId: p.id, icp: p.prepared.intercomProductionId, icl, expiresInS: 3600,
      })).body;
    const la = await link(A, 'commentator1', '1');
    const lb = await link(B, 'commentator1', '1');
    const asCommentator = (t) => ({ 'x-commentator-token': t });
    expect((await api('GET', `/ic/api/v1/production/${A.prepared.intercomProductionId}`, undefined, asCommentator(la.token))).status).toBe(200);
    expect((await api('GET', `/ic/api/v1/production/${B.prepared.intercomProductionId}`, undefined, asCommentator(la.token))).status).toBe(403);
    expect((await api('GET', `/ic/api/v1/production/${A.prepared.intercomProductionId}`, undefined, asCommentator(la.companionToken))).status).toBe(401);
    const own = await api('GET', '/commentator-api/companion', undefined, asCommentator(la.token));
    expect(own.status).toBe(200);
    expect(own.body.position).toBe('commentator1');

    const wsA = await connect(`ws://127.0.0.1:${port}/ws?position=commentator1&ct=${encodeURIComponent(la.token)}`);
    const wsB = await connect(`ws://127.0.0.1:${port}/ws?position=commentator1&ct=${encodeURIComponent(lb.token)}`);
    const gotA = [];
    const gotB = [];
    wsA.on('message', (d) => gotA.push(JSON.parse(d).command));
    wsB.on('message', (d) => gotB.push(JSON.parse(d).command));
    let r = await api('GET', `/api/commentator1/talk/toggle?token=${encodeURIComponent(own.body.token)}`, undefined, {});
    expect(r.body.delivered).toBe(1);
    expect((await api('GET', `/api/commentator1/line/2/talk?token=${encodeURIComponent(own.body.token)}`, undefined, {})).status).toBe(200);
    await sleep(100);
    expect(gotA).toEqual(['talk/toggle', 'line/2/talk']);
    expect(gotB).toEqual([]);
    expect((await api('GET', `/api/commentator2/talk/toggle?token=${encodeURIComponent(la.companionToken)}`, undefined, {})).status).toBe(401);
    expect((await api('GET', '/api/commentator1/cough/down?token=bt&production=show_b', undefined, {})).body.delivered).toBe(1);
    wsA.send(JSON.stringify({ type: 'state', state: { onAir: true } }));
    await sleep(100);
    expect((await api('GET', `/api/commentator1/state/onAir?token=${encodeURIComponent(la.companionToken)}`, undefined, {})).body).toBe(true);
    expect((await list()).onAir[A.id]).toEqual(['commentator1']);
    // Joined, then running once the page reports its program running.
    expect((await list()).desks[A.id]).toEqual({ connected: ['commentator1'], running: [], webrtc: {} });
    wsA.send(JSON.stringify({ type: 'state', state: { onAir: true, program: 'running' } }));
    await sleep(100);
    expect((await list()).desks[A.id].running).toEqual(['commentator1']);

    // ---- editing a prepared production re-runs its setup; renaming refused ----
    A = await get('show_a');
    expect((await api('PUT', `/producer-api/productions/${A.id}`, { ...A, name: 'renamed' })).status).toBe(409);
    expect((await api('PUT', `/producer-api/productions/${A.id}`, { ...A, positions: 3 })).status).toBe(200);
    A = await waitFor('3 positions', async () => {
      const p = await get('show_a');
      return p.prepared?.positions.length === 3 ? p : null;
    });
    expect(at('video_in_13')).toBe('Whip');
    expect(olA.sources.filter((s) => s.sourceId === 'src-main')).toHaveLength(1);
    expect(A.prepared.created.openLive).toBe(true);
    expect((await api('PUT', `/producer-api/productions/${A.id}`, { ...A, rev: 'stale' })).status).toBe(409);

    // ---- delete refused while active, then deleted with what it created ----
    olA.status = 'active';
    expect((await api('DELETE', `/producer-api/productions/${A.id}`)).status).toBe(409);
    olA.status = 'inactive';
    expect((await api('DELETE', `/producer-api/productions/${A.id}`)).status).toBe(200);
    expect(ol.some((x) => x.name === 'show_a')).toBe(false);
    expect(ic.some((x) => x.name === 'show_a')).toBe(false);
    expect((await api('GET', `/ic/api/v1/production/${A.prepared.intercomProductionId}`, undefined, asCommentator(la.token))).status).toBe(401);
    wsA.close();

    // ---- automatic deletion after the retention time ----
    await api('POST', '/producer-api/productions', preset('old_show', { positions: 1 }));
    const D = await waitStatus('old_show', 'prepared');
    expect((await api('PUT', `/producer-api/productions/${D.id}`, { ...D, startsAt: iso(-8 * 24 * HOUR) })).status).toBe(200);
    await waitFor('old_show deleted', async () => !(await get('old_show')));
    await waitFor('old_show EOLPC deleted', async () => !ol.some((x) => x.name === 'old_show'));
    expect(log).toMatch(/old_show\] expired/);

    // ---- activation ----
    await api('POST', '/producer-api/productions', preset('auto_on', { positions: 1, startsAt: iso(10 * 60_000), autoActivate: true, activateMinutes: 30 }));
    await api('POST', '/producer-api/productions', preset('auto_off', { positions: 1, startsAt: iso(10 * 60_000) }));
    const E = await waitFor('auto_on activated', async () => {
      const p = await get('auto_on');
      return p?.activatedAt ? p : null;
    });
    const olE = ol.find((x) => x.name === 'auto_on');
    expect(olE.status).toBe('active');
    await sleep(1000);
    expect(olE.activations).toBe(1);
    const F = await waitStatus('auto_off', 'prepared');
    await sleep(800);
    expect(ol.find((x) => x.name === 'auto_off').status).toBe('inactive');
    expect((await api('POST', `/producer-api/productions/${F.id}/activate`)).status).toBe(200);
    expect(ol.find((x) => x.name === 'auto_off').status).toBe('active');
    await api('POST', '/producer-api/productions', preset('far_off', { positions: 1, startsAt: iso(5 * 24 * HOUR) }));
    const G = await waitFor('far_off', async () => get('far_off'));
    expect((await api('POST', `/producer-api/productions/${G.id}/activate`)).status).toBe(409);
    r = await api('PUT', `/producer-api/productions/${E.id}`, { ...(await get('auto_on')), startsAt: iso(20 * 60_000) });
    expect(r.body.activatedAt).toBeNull();
    await waitFor('auto_on re-activated record', async () => (await get('auto_on')).activatedAt);
    expect(olE.activations).toBe(1); // already active: not activated twice
    await waitFor('active status shown', async () => (await list()).openLive[E.id]?.status === 'active', 15_000);
    olE.status = 'inactive';
    ol.find((x) => x.name === 'auto_off').status = 'inactive';

    // ---- local SRT production: intercom only, SRT settings handed to each link ----
    expect((await api('POST', '/producer-api/productions', preset('srt_bad', { transport: 'srt', srt: { input: { mode: 'caller', port: 9000 }, outputs: [] } }))).status).toBe(400);
    expect((await api('POST', '/producer-api/productions', preset('srt_show', {
      transport: 'srt',
      autoActivate: true,
      content: undefined,
      srt: {
        input: { mode: 'caller', host: '10.0.0.5', port: 9000, passphrase: 'a passphrase!' },
        outputs: [{ mode: 'caller', host: '10.0.0.5', port: 9001 }, { mode: 'listener', port: 9002 }],
        video: 'webcam',
      },
    }))).status).toBe(201);
    const S = await waitStatus('srt_show', 'prepared');
    expect(ol.some((x) => x.name === 'srt_show')).toBe(false);
    expect(ic.some((x) => x.name === 'srt_show')).toBe(true);
    expect(S.prepared.openLiveProductionId).toBeNull();
    expect(S.prepared.created).toEqual({ openLive: false, intercom: true });
    expect(S.prepared.positions.map((p) => p.mixerInput)).toEqual([null, null]);
    expect(S.autoActivate).toBe(false);
    expect((await api('POST', `/producer-api/productions/${S.id}/activate`)).status).toBe(409);
    const ls = await link(S, 'commentator2', S.prepared.positions[1].intercomLineId);
    const srtCfg = await api('GET', '/commentator-api/srt', undefined, asCommentator(ls.token));
    expect(srtCfg.status).toBe(200);
    expect(srtCfg.body).toMatchObject({ production: 'srt_show', preview: '720p', video: 'webcam' });
    expect(srtCfg.body.output).toMatchObject({ mode: 'listener', port: 9002, latency: 200 });
    expect(srtCfg.body.input).toMatchObject({ host: '10.0.0.5', passphrase: 'a passphrase!' });
    expect(srtCfg.body.lanWebrtc).toBe(false);
    // A page reports its LAN WebRTC address; the producer list shows it (well-formed ones only).
    const wsS = await connect(`ws://127.0.0.1:${port}/ws?position=commentator2&ct=${encodeURIComponent(ls.token)}`);
    wsS.send(JSON.stringify({ type: 'state', state: { program: 'running', webrtc: 'http://192.168.1.10:8950/?k=abc_123 javascript:alert(1) http://x/?k=<b>' } }));
    await sleep(100);
    expect((await list()).desks[S.id].webrtc).toEqual({ commentator2: ['http://192.168.1.10:8950/?k=abc_123'] });
    wsS.close();
    expect((await api('GET', '/commentator-api/srt', undefined, asCommentator(lb.token))).status).toBe(404); // an EOLPC link
    expect((await api('GET', `/ic/api/v1/production/${S.prepared.intercomProductionId}`, undefined, asCommentator(ls.token))).status).toBe(200);
    expect((await list()).openLive[S.id]).toBeUndefined();

    // ---- WebRTC gateway production: intercom only, WHIP/WHEP addresses handed to each link ----
    const gwPreset = (extra = {}) => preset('gw_show', {
      transport: 'webrtc',
      autoActivate: true,
      content: undefined,
      webrtc: {
        input: { url: 'https://gw.example.com/whep/program', token: 'in-token' },
        pgm: { url: 'https://gw.example.com/whep/pgm', token: '' },
        outputs: [{ url: 'https://gw.example.com/whip/commentary/1', token: 'c1' }, { url: 'https://gw.example.com/whip/commentary/2', token: 'c2' }],
        video: 'webcam',
        decoderDelay: 150,
        turn: { urls: 'turn:turn.example.com:3478', username: 'u', credential: 'p' },
      },
      ...extra,
    });
    const gwBad = async (webrtc) => (await api('POST', '/producer-api/productions', gwPreset({ webrtc: { ...gwPreset().webrtc, ...webrtc } }))).status;
    expect(await gwBad({ input: { url: 'http://gw.example.com/whep/program' } })).toBe(400); // plain http to another computer
    expect(await gwBad({ input: { url: 'gw.example.com/whep' } })).toBe(400); // not an address
    expect(await gwBad({ input: { url: 'https://user:pw@gw.example.com/whep' } })).toBe(400); // credentials in the address
    expect(await gwBad({ outputs: [{ url: 'https://gw.example.com/whip/commentary/1' }] })).toBe(400); // one WHIP for two positions
    expect(await gwBad({ outputs: [{ url: 'https://gw.example.com/whip/c' }, { url: 'https://gw.example.com/whip/c' }] })).toBe(400); // shared WHIP
    expect(await gwBad({ input: { url: 'https://gw.example.com/whep/program', token: 'has space' } })).toBe(400);
    expect(await gwBad({ turn: { urls: 'stun:x' } })).toBe(400);
    expect((await api('POST', '/producer-api/productions', gwPreset())).status).toBe(201);
    const Gw = await waitStatus('gw_show', 'prepared');
    expect(ol.some((x) => x.name === 'gw_show')).toBe(false);
    expect(ic.some((x) => x.name === 'gw_show')).toBe(true);
    expect(Gw.prepared.openLiveProductionId).toBeNull();
    expect(Gw.prepared.positions.map((p) => p.mixerInput)).toEqual([null, null]);
    expect(Gw.autoActivate).toBe(false);
    expect(Gw.srt).toBeNull();
    expect((await api('POST', `/producer-api/productions/${Gw.id}/activate`)).status).toBe(409);
    const lg = await link(Gw, 'commentator2', Gw.prepared.positions[1].intercomLineId);
    const gwCfg = await api('GET', '/commentator-api/webrtc', undefined, asCommentator(lg.token));
    expect(gwCfg.status).toBe(200);
    expect(gwCfg.body).toEqual({
      production: 'gw_show',
      input: { url: 'https://gw.example.com/whep/program', token: 'in-token' },
      pgm: { url: 'https://gw.example.com/whep/pgm', token: '' },
      output: { url: 'https://gw.example.com/whip/commentary/2', token: 'c2' },
      video: 'webcam',
      decoderDelay: 150,
      iceServers: [{ urls: 'turn:turn.example.com:3478', username: 'u', credential: 'p' }],
    });
    expect((await api('GET', '/commentator-api/srt', undefined, asCommentator(lg.token))).status).toBe(404);
    expect((await api('GET', '/commentator-api/webrtc', undefined, asCommentator(ls.token))).status).toBe(404); // a Local SRT link
    expect((await api('GET', '/commentator-api/webrtc', undefined, asCommentator(lb.token))).status).toBe(404); // an EOLPC link
    // Running once a page receives the incoming stream; it cannot turn into another kind of production.
    const wsG = await connect(`ws://127.0.0.1:${port}/ws?position=commentator2&ct=${encodeURIComponent(lg.token)}`);
    wsG.send(JSON.stringify({ type: 'state', state: { program: 'running', transport: 'webrtc' } }));
    await sleep(100);
    expect((await list()).desks[Gw.id].running).toEqual(['commentator2']);
    expect((await api('PUT', `/producer-api/productions/${Gw.id}`, { ...Gw, transport: 'srt', srt: { input: { mode: 'caller', host: 'h', port: 9000 }, outputs: [{ mode: 'caller', host: 'h', port: 9001 }, { mode: 'caller', host: 'h', port: 9002 }] } })).status).toBe(409);
    // Stop: the page is sent out and the link refused until it is started again; EOLPC is never called.
    const gotG = [];
    wsG.on('message', (d) => gotG.push(JSON.parse(d).type));
    expect((await api('POST', `/producer-api/productions/${Gw.id}/stop`)).status).toBe(200);
    await sleep(100);
    expect(gotG).toEqual(['stopped']);
    wsG.close();
    expect((await api('GET', '/commentator-api/webrtc', undefined, asCommentator(lg.token))).status).toBe(409);
    expect((await api('POST', `/producer-api/productions/${Gw.id}/activate`)).status).toBe(200);
    expect((await api('GET', '/commentator-api/webrtc', undefined, asCommentator(lg.token))).status).toBe(200);
    // Editing an address takes effect for links already made.
    const gwEdited = gwPreset({ webrtc: { ...gwPreset().webrtc, pgm: null, turn: null } });
    expect((await api('PUT', `/producer-api/productions/${Gw.id}`, { ...gwEdited, rev: (await get('gw_show')).rev })).status).toBe(200);
    const gwCfg2 = (await api('GET', '/commentator-api/webrtc', undefined, asCommentator(lg.token))).body;
    expect([gwCfg2.pgm, gwCfg2.iceServers]).toEqual([null, []]);
    expect((await api('DELETE', `/producer-api/productions/${Gw.id}`)).status).toBe(200);
    expect(ic.some((x) => x.name === 'gw_show')).toBe(false);

    // ---- stop by hand, and at the end time ----
    expect((await api('POST', '/producer-api/productions', preset('bad_end', { endsAt: iso(-HOUR) }))).status).toBe(400);
    expect((await api('POST', '/producer-api/productions', preset('long_end', { endsAt: iso(9 * 24 * HOUR) }))).status).toBe(400);
    // EOLPC: Stop deactivates it and sends the pages out; Start now runs it again.
    await api('POST', '/producer-api/productions', preset('stop_me', { positions: 1, startsAt: iso(10 * 60_000), autoActivate: true, activateMinutes: 30 }));
    let H = await waitFor('stop_me activated', async () => ((await get('stop_me'))?.activatedAt ? get('stop_me') : null));
    const olH = ol.find((x) => x.name === 'stop_me');
    expect(olH.status).toBe('active');
    const lh = await link(H, 'commentator1', H.prepared.positions[0].intercomLineId);
    const wsH = await connect(`ws://127.0.0.1:${port}/ws?position=commentator1&ct=${encodeURIComponent(lh.token)}`);
    const gotH = [];
    wsH.on('message', (d) => gotH.push(JSON.parse(d).type));
    r = await api('POST', `/producer-api/productions/${H.id}/stop`);
    expect(r.status).toBe(200);
    expect(r.body.stoppedAt).toEqual(expect.any(String));
    expect(olH.status).toBe('inactive');
    await sleep(100);
    expect(gotH).toEqual(['stopped']);
    wsH.close();
    await sleep(800);
    expect(olH.status).toBe('inactive'); // not activated again by the scheduler
    expect(log).toMatch(/stop_me\] stopped \(by producer key\)/);
    r = await api('POST', `/producer-api/productions/${H.id}/activate`);
    expect(r.body.stoppedAt).toBeNull();
    expect(olH.status).toBe('active');
    olH.status = 'inactive';
    expect((await api('POST', `/producer-api/productions/${(await get('far_off')).id}/stop`)).status).toBe(409); // not prepared

    // End time: started automatically, stopped automatically at the end.
    await api('POST', '/producer-api/productions', preset('ends_soon', { positions: 1, startsAt: iso(-HOUR), endsAt: iso(4000), autoActivate: true }));
    await waitFor('ends_soon activated', async () => (await get('ends_soon'))?.activatedAt);
    const olI = ol.find((x) => x.name === 'ends_soon');
    expect(olI.status).toBe('active');
    const I = await waitFor('ends_soon stopped', async () => ((await get('ends_soon')).stoppedAt ? get('ends_soon') : null));
    expect(olI.status).toBe('inactive');
    expect(log).toMatch(/ends_soon\] stopped \(broadcast ended/);
    // Started again after its end: the producer chose to run on, so it is not stopped again.
    await api('POST', `/producer-api/productions/${I.id}/activate`);
    await sleep(1000);
    expect(olI.status).toBe('active');
    expect((await get('ends_soon')).stoppedAt).toBeNull();
    olI.status = 'inactive';

    // Local SRT: a stopped production refuses to run until it is started again.
    expect((await api('POST', `/producer-api/productions/${S.id}/stop`)).status).toBe(200);
    expect((await api('GET', '/commentator-api/srt', undefined, asCommentator(ls.token))).status).toBe(409);
    expect((await api('POST', `/producer-api/productions/${S.id}/activate`)).status).toBe(200);
    expect((await api('GET', '/commentator-api/srt', undefined, asCommentator(ls.token))).status).toBe(200);

    // ---- only what a production created is deleted, even after a failed setup ----
    // The setup fails right after creating the intercom production; the retry finds
    // it, and it is still deleted with the production.
    fake.state.failIcGet = 1;
    await api('POST', '/producer-api/productions', preset('flaky_show', { positions: 1 }));
    const failed = await waitStatus('flaky_show', 'error');
    expect(failed.owned).toMatchObject({ intercom: expect.any(String), openLive: expect.any(String) });
    expect((await api('POST', `/producer-api/productions/${failed.id}/prepare`)).status).toBe(200);
    const flaky = await waitStatus('flaky_show', 'prepared');
    expect(flaky.prepared.created).toEqual({ openLive: true, intercom: true });
    expect((await api('DELETE', `/producer-api/productions/${flaky.id}`)).status).toBe(200);
    expect(ic.some((x) => x.name === 'flaky_show')).toBe(false);
    expect(ol.some((x) => x.name === 'flaky_show')).toBe(false);

    // Renamed since (the id now belongs to someone else): kept.
    await api('POST', '/producer-api/productions', preset('guard_show', { positions: 1 }));
    const guard = await waitStatus('guard_show', 'prepared');
    ic.find((x) => x.name === 'guard_show').name = 'someone_elses';
    ol.find((x) => x.name === 'guard_show').name = 'someone_elses_too';
    expect((await api('DELETE', `/producer-api/productions/${guard.id}`)).status).toBe(200);
    expect(ic.some((x) => x.name === 'someone_elses')).toBe(true);
    expect(ol.some((x) => x.name === 'someone_elses_too')).toBe(true);
    expect(log).toMatch(/is now called "someone_elses"; not deleting it/);

    // Its intercom production was removed by hand (intercom-manager then answers 500): deleting still works.
    await api('POST', '/producer-api/productions', preset('hand_show', { positions: 1, transport: 'srt', content: undefined, srt: { input: { mode: 'caller', host: 'h', port: 9000 }, outputs: [{ mode: 'caller', host: 'h', port: 9001 }] } }));
    const hand = await waitStatus('hand_show', 'prepared');
    ic.splice(ic.findIndex((x) => x.name === 'hand_show'), 1);
    expect((await api('DELETE', `/producer-api/productions/${hand.id}`)).status).toBe(200);
    expect(log).toMatch(/already gone/);

    // ---- picking existing productions: program input, guest slots and lines ----
    ol.push({
      _id: 'ol-studio', name: 'Studio show', status: 'inactive', createdAt: '2026-01-01',
      sources: [
        { sourceId: 'src-cam', mixerInput: 'video_in_0' },
        { sourceId: 'Whip', mixerInput: 'video_in_15', returnFeed: { synced: 'program-minus' } },
        { sourceId: 'src-x', mixerInput: 'video_in_14' },
      ],
    });
    ic.push({ productionId: '90', name: 'Studio chat', lines: [{ id: '1', name: 'producer' }, { id: '2', name: 'director' }] });
    const olStudio = ol.find((x) => x._id === 'ol-studio');
    const icStudio = ic.find((x) => x.productionId === '90');
    const picked = (extra = {}) => preset('pick_show', {
      linePrefix: 'comm',
      content: undefined,
      openLive: { productionId: 'ol-studio', programInput: 'video_in_0', slots: ['video_in_15', 'new'] },
      intercom: { productionId: '90', lines: ['1', 'new'] },
      ...extra,
    });
    expect((await api('POST', '/producer-api/productions', picked({ openLive: { productionId: 'ol-studio', slots: ['new', 'new'] } }))).status).toBe(400); // no program input
    expect((await api('POST', '/producer-api/productions', picked({ openLive: { productionId: 'ol-studio', programInput: 'video_in_0', slots: ['video_in_15', 'video_in_15'] } }))).status).toBe(400);
    expect((await api('POST', '/producer-api/productions', picked({ openLive: { productionId: 'ol-studio', programInput: 'video_in_0', slots: ['video_in_0', 'new'] } }))).status).toBe(400);
    expect((await api('POST', '/producer-api/productions', picked())).status).toBe(201);
    let K = await waitStatus('pick_show', 'prepared');
    expect(ol.some((x) => x.name === 'pick_show')).toBe(false); // nothing created by name
    expect(ic.some((x) => x.name === 'pick_show')).toBe(false);
    expect(K.prepared).toMatchObject({ openLiveProductionId: 'ol-studio', intercomProductionId: '90', programInput: 'video_in_0', created: { openLive: false, intercom: false } });
    expect(K.prepared.positions.map((x) => [x.label, x.mixerInput, x.intercomLineId, x.lineName])).toEqual([
      ['comm1', 'video_in_15', '1', 'producer'],
      ['comm2', 'video_in_13', '3', 'comm2'], // the highest free input; a new line
    ]);
    expect(olStudio.sources).toHaveLength(4);
    expect(K.owned.added).toEqual({
      slots: [{ productionId: 'ol-studio', mixerInput: 'video_in_13', position: 2 }],
      lines: [{ productionId: '90', lineId: '3', name: 'comm2', position: 2 }],
      // The picked program input's commentator preview, recorded so the delete takes it off.
      previews: [{ productionId: 'ol-studio', mixerInput: 'video_in_0', sourceId: 'src-cam' }],
    });
    expect(K.prepared.preview).toBe(true);
    expect(olStudio.sources.find((s) => s.mixerInput === 'video_in_0')).toEqual({ sourceId: 'src-cam', mixerInput: 'video_in_0', commentatorPreview: true });
    // Setup again: what it added is reused, nothing added twice. Renaming is fine; switching productions is not.
    expect((await api('PUT', `/producer-api/productions/${K.id}`, { ...K, name: 'pick_renamed' })).status).toBe(200);
    K = await waitFor('setup again', async () => {
      const p = await get('pick_renamed');
      return p?.status === 'prepared' && !(await list()).preparing.includes(p.id) ? p : null;
    });
    expect(olStudio.sources).toHaveLength(4);
    expect(icStudio.lines).toHaveLength(3);
    expect(K.owned.added.slots).toHaveLength(1);
    expect(K.owned.added.previews).toHaveLength(1);
    expect((await api('PUT', `/producer-api/productions/${K.id}`, { ...K, openLive: null, content: { sources: ['src-main'] } })).status).toBe(409);
    const lk = await link(K, 'comm1', '1');
    expect((await api('GET', '/ic/api/v1/production/90', undefined, asCommentator(lk.token))).status).toBe(200);
    // Delete: refused while the picked production runs; then only what was added is removed.
    olStudio.status = 'active';
    expect((await api('DELETE', `/producer-api/productions/${K.id}`)).status).toBe(409);
    expect(olStudio.sources).toHaveLength(4);
    expect(icStudio.lines).toHaveLength(3);
    olStudio.status = 'inactive';
    expect((await api('DELETE', `/producer-api/productions/${K.id}`)).status).toBe(200);
    expect(olStudio.sources.map((s) => s.mixerInput).sort()).toEqual(['video_in_0', 'video_in_14', 'video_in_15']);
    expect(olStudio.sources.find((s) => s.mixerInput === 'video_in_0')).toEqual({ sourceId: 'src-cam', mixerInput: 'video_in_0' });
    expect(icStudio.lines.map((l) => l.name)).toEqual(['producer', 'director']);
    expect(ol.includes(olStudio) && ic.includes(icStudio)).toBe(true);

    // Local SRT with a picked intercom production; an added line renamed since is kept.
    await api('POST', '/producer-api/productions', preset('pick_srt', {
      positions: 1, transport: 'srt', content: undefined, intercom: { productionId: '90', lines: ['new'] },
      srt: { input: { mode: 'caller', host: 'h', port: 9000 }, outputs: [{ mode: 'caller', host: 'h', port: 9001 }] },
    }));
    const L = await waitStatus('pick_srt', 'prepared');
    expect(L.prepared.positions[0]).toMatchObject({ label: 'commentator1', mixerInput: null, lineName: 'commentator1' });
    icStudio.lines.find((l) => l.name === 'commentator1').name = 'renamed_by_someone';
    expect((await api('DELETE', `/producer-api/productions/${L.id}`)).status).toBe(200);
    expect(icStudio.lines.map((l) => l.name)).toEqual(['producer', 'director', 'renamed_by_someone']);
    expect(log).toMatch(/now called "renamed_by_someone"; leaving it/);

    // A prepared production switches intercom production: the one it created is deleted, the picked one kept.
    // Also an optional PGM feed for the picture-in-picture.
    const srtWith = (extra) => preset('switch_srt', {
      positions: 1, transport: 'srt', content: undefined,
      srt: { input: { mode: 'caller', host: 'h', port: 9000 }, pgm: { mode: 'caller', host: 'h', port: 9003 }, outputs: [{ mode: 'caller', host: 'h', port: 9001 }] },
      ...extra,
    });
    expect((await api('POST', '/producer-api/productions', srtWith({ srt: { input: { mode: 'caller', host: 'h', port: 9000 }, pgm: { mode: 'caller', port: 9003 }, outputs: [{ mode: 'caller', host: 'h', port: 9001 }] } }))).status).toBe(400); // PGM without a host
    expect((await api('POST', '/producer-api/productions', srtWith())).status).toBe(201);
    let W = await waitStatus('switch_srt', 'prepared');
    const createdIc = W.owned.intercom;
    expect(ic.some((x) => x.productionId === createdIc && x.name === 'switch_srt')).toBe(true);
    const lw = await link(W, 'commentator1', W.prepared.positions[0].intercomLineId);
    expect((await api('GET', '/commentator-api/srt', undefined, asCommentator(lw.token))).body.pgm).toMatchObject({ host: 'h', port: 9003 });
    expect((await api('PUT', `/producer-api/productions/${W.id}`, { ...W, intercom: { productionId: '90', lines: ['1'] } })).status).toBe(200);
    W = await waitFor('switched', async () => {
      const p = await get('switch_srt');
      return p?.prepared?.intercomProductionId === '90' && !(await list()).preparing.includes(p.id) ? p : null;
    });
    expect(ic.some((x) => x.productionId === createdIc)).toBe(false);
    expect(W.owned.intercom).toBeNull();
    expect(W.prepared.positions[0]).toMatchObject({ intercomLineId: '1', lineName: 'producer' });
    expect((await api('DELETE', `/producer-api/productions/${W.id}`)).status).toBe(200);
    expect(icStudio.lines.map((l) => l.name)).toEqual(['producer', 'director', 'renamed_by_someone']);
    expect(ic.includes(icStudio)).toBe(true);

    // ---- restart: B and its link survive ----
    await stop();
    await start();
    expect((await get('show_b')).status).toBe('prepared');
    expect((await api('GET', `/ic/api/v1/production/${B.prepared.intercomProductionId}`, undefined, asCommentator(lb.token))).status).toBe(200);
    wsB.close();

    // ---- cleanup through the API ----
    for (const p of (await list()).items) expect((await api('DELETE', `/producer-api/productions/${p.id}`)).status).toBe(200);
    expect((await list()).items).toHaveLength(0);
    expect(ol.some((x) => x.name === 'show_b')).toBe(false);
    expect(ic.some((x) => x.name === 'srt_show')).toBe(false);
  }, 120_000);

  test("producer's Control: snapshot, levels and meters up, checked levels and off air / cough down", async () => {
    await api('POST', '/producer-api/productions', preset('control_show', { positions: 2 }));
    const S = await waitStatus('control_show', 'prepared');
    const tok = async (pos) =>
      (await api('POST', '/producer-api/commentator-token', { position: pos, productionId: S.id, icp: S.prepared.intercomProductionId, icl: '1', expiresInS: 3600 })).body.token;
    const page = await connect(`ws://127.0.0.1:${port}/ws?position=commentator1&ct=${encodeURIComponent(await tok('commentator1'))}`);
    const toPage = [];
    page.on('message', (d) => toPage.push(JSON.parse(d)));
    page.send(JSON.stringify({ type: 'state', state: { mode: 'talk', onAir: true, cough: false } }));
    page.send(JSON.stringify({ type: 'levels', levels: { micLevel: 1, programReturnLevel: 0.8 } }));
    page.send(JSON.stringify({ type: 'info', info: { name: 'Anna', mic: 'Sennheiser USB headset', duo: false } }));
    await sleep(100);

    // Only from this server's own pages, and only for a producer.
    const origin = { origin: base };
    const control = (q, headers = origin) =>
      new Promise((res) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/control?${q}`, { headers });
        ws.on('open', () => res({ ws, ok: true }));
        ws.on('error', () => res({ ws, ok: false }));
      });
    expect((await control(`production=${S.id}&key=wrong`)).ok).toBe(false);
    expect((await control(`production=${S.id}&key=pk`, { origin: 'https://evil.example' })).ok).toBe(false);
    expect((await control(`production=${S.id}&key=pk`, {})).ok).toBe(false);
    expect((await control(`production=nope&key=pk`)).ok).toBe(false);

    const { ws: ctl } = await control(`production=${S.id}&key=pk`);
    const toCtl = [];
    ctl.on('message', (d) => toCtl.push(JSON.parse(d)));
    await waitFor('snapshot', async () => toCtl.find((m) => m.type === 'snapshot'));
    expect(toCtl[0].desks.commentator1).toMatchObject({ state: { onAir: true }, levels: { programReturnLevel: 0.8 }, info: { name: 'Anna' } });
    // The page is told someone watches, so it sends meters; they reach the producer, as do changes.
    await waitFor('watch on', async () => toPage.find((m) => m.type === 'watch' && m.on));
    page.send(JSON.stringify({ type: 'meters', meters: { mic: -12, program: -20, intercom: -100 } }));
    page.send(JSON.stringify({ type: 'levels', levels: { micLevel: 1.2, programReturnLevel: 0.8 } }));
    await waitFor('meters and levels', async () => toCtl.some((m) => m.type === 'meters' && m.meters.mic === -12) && toCtl.some((m) => m.type === 'levels' && m.levels.micLevel === 1.2));
    // Connection health is passed on as it is, with the position.
    const health = { links: [{ name: 'Commentary to EOLPC', grade: 'warn', state: 'connected', lossPct: 2 }], cpu: null, hidden: false };
    page.send(JSON.stringify({ type: 'health', health }));
    await waitFor('connection health', async () => toCtl.some((m) => m.type === 'health' && m.position === 'commentator1' && JSON.stringify(m.health) === JSON.stringify(health)));

    // Levels: unknown names dropped, values clamped; nothing left = nothing sent.
    ctl.send(JSON.stringify({ type: 'set', position: 'commentator1', patch: { micLevel: 5, sidetoneLevel: -1, onAir: true, evil: 'x' } }));
    ctl.send(JSON.stringify({ type: 'set', position: 'commentator1', patch: { programOn: true } }));
    // Off air and cough only; never on air.
    for (const command of ['mode/talk', 'talk/toggle', 'mode/off', 'cough/down', 'cough/up']) ctl.send(JSON.stringify({ type: 'command', position: 'commentator1', command }));
    // A position nobody is at gets nothing (and must not throw).
    ctl.send(JSON.stringify({ type: 'set', position: 'commentator2', patch: { micLevel: 1 } }));
    await waitFor('commands at the page', async () => toPage.filter((m) => m.type === 'command').length === 3);
    expect(toPage.filter((m) => m.type === 'set')).toEqual([{ type: 'set', patch: { micLevel: 2, sidetoneLevel: 0 }, by: 'producer' }]);
    expect(toPage.filter((m) => m.type === 'command').map((m) => m.command)).toEqual(['mode/off', 'cough/down', 'cough/up']);
    expect(log).toContain('[producer] producer key: control control_show/commentator1 {"micLevel":2,"sidetoneLevel":0}');

    // The page leaves: the producer is told. The last producer closes: the page stops its meters.
    const page2 = await connect(`ws://127.0.0.1:${port}/ws?position=commentator2&ct=${encodeURIComponent(await tok('commentator2'))}`);
    const toPage2 = [];
    page2.on('message', (d) => toPage2.push(JSON.parse(d)));
    await waitFor('watch on for a page joining later', async () => toPage2.find((m) => m.type === 'watch' && m.on));
    page.close();
    await waitFor('gone', async () => toCtl.find((m) => m.type === 'gone' && m.position === 'commentator1'));
    ctl.close();
    await waitFor('watch off', async () => toPage2.find((m) => m.type === 'watch' && m.on === false));
    page2.close();
  }, 60_000);
});
