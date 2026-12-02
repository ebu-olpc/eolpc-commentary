// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/** The real server sends the fixed key/header of a self-hosted upstream, and nothing else. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test, expect, beforeAll, afterAll } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

describe('self-hosted upstream auth (server)', () => {
  const seen = [];
  let upstream, srv, base, log = '';

  beforeAll(async () => {
    upstream = http.createServer((req, res) => {
      seen.push({ url: req.url, authorization: req.headers.authorization, gw: req.headers['x-gw'] });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(req.url.startsWith('/ic/') ? '{"productions":[]}' : '[]');
    });
    await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
    const up = `http://127.0.0.1:${upstream.address().port}`;
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upauth-'));
    const keyFile = path.join(dataDir, 'ol-key');
    fs.writeFileSync(keyFile, 'ol-secret\n');
    srv = spawn(process.execPath, ['server/index.mjs'], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        EOLPC_URL: `${up}/ol`,
        INTERCOM_URL: `${up}/ic`,
        EOLPC_API_KEY_FROM: `file:${keyFile}`,
        INTERCOM_AUTH_HEADER: 'X-Gw: ic-secret',
        PRODUCER_KEY: 'pk',
        BRIDGE_TOKEN: 'bt',
        PORT: String(port),
        DATA_DIR: dataDir,
        LIFECYCLE_TICK_MS: '3600000',
        NTP_SERVERS: 'off',
        LOCAL_COMMENTARY_DOWNLOADS: 'off',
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
  }, 20_000);

  afterAll(async () => {
    srv?.kill();
    await new Promise((r) => upstream?.close(r));
  });

  test('producer routes carry the key / header; guest routes only the caller\'s token', async () => {
    const P = { 'x-producer-key': 'pk' };
    expect((await fetch(`${base}/ol/api/v1/productions`, { headers: P })).status).toBe(200);
    expect((await fetch(`${base}/ic/api/v1/productionlist`, { headers: P })).status).toBe(200);
    expect((await fetch(`${base}/ol/api/v1/guests/abc/session/status`, { headers: { authorization: 'Bearer invite' } })).status).toBe(200);

    const at = (u) => seen.filter((s) => s.url.startsWith(u)).at(-1);
    expect(at('/ol/api/v1/productions')).toMatchObject({ authorization: 'Bearer ol-secret', gw: undefined });
    expect(at('/ic/api/v1/productionlist')).toMatchObject({ authorization: undefined, gw: 'ic-secret' });
    expect(at('/ol/api/v1/guests/')).toMatchObject({ authorization: 'Bearer invite', gw: undefined });

    expect(log).toContain('EOLPC_API_KEY');
    expect(log).toMatch(/Upstream auth: EOLPC API key, intercom x-gw header/);
    expect(log).not.toContain('ol-secret');
    expect(log).not.toContain('ic-secret');
  });
});
