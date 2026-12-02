// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Local commentary downloads (server/downloads.mjs): built in the background
 * when missing or outdated, offered once built. The real build is replaced by
 * a small script that writes the files.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { createDownloads } from '../server/downloads.mjs';
import { VERSION } from '../local-commentary/paths.mjs';

const tmps = [];
const servers = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  for (const d of tmps.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A root with local-commentary/dist and a fake build that writes `version` there. */
function fakeRoot({ version = VERSION, fail = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'downloads-'));
  tmps.push(root);
  const dist = path.join(root, 'local-commentary', 'dist');
  fs.mkdirSync(dist, { recursive: true });
  const script = path.join(root, 'fake-build.mjs');
  fs.writeFileSync(
    script,
    fail
      ? 'console.error("no network"); process.exit(1);'
      : `import fs from 'node:fs';
         await new Promise((r) => setTimeout(r, 200));
         fs.writeFileSync(${JSON.stringify(path.join(dist, 'LocalCommentary-windows-x64.exe'))}, 'exe');
         fs.writeFileSync(${JSON.stringify(path.join(dist, 'local-commentary-linux-x64'))}, 'elf!');
         fs.writeFileSync(${JSON.stringify(path.join(dist, 'VERSION'))}, ${JSON.stringify(`${version}\n`)});`,
  );
  return { root, dist, buildCommand: [process.execPath, script] };
}

async function serve(downloads) {
  const server = http.createServer((req, res) => downloads.route(req, res, new URL(req.url, 'http://x').pathname));
  servers.push(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${server.address().port}`;
}

const waitFor = async (check) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
};

describe('Local commentary downloads', () => {
  test('builds when missing, then serves the program files', async () => {
    const { root, buildCommand } = fakeRoot();
    const d = createDownloads({ root, env: { LOCAL_COMMENTARY_DOWNLOADS: 'build' }, buildCommand, log: () => {} });
    const base = await serve(d);
    d.start();
    expect(d.info().state).toBe('building');
    const early = await fetch(`${base}/download/local-commentary/LocalCommentary-windows-x64.exe`);
    expect(early.status).toBe(503);
    expect((await early.json()).error).toMatch(/being prepared/);

    await waitFor(() => d.info().state !== 'building');
    const info = await (await fetch(`${base}/download/local-commentary`)).json();
    expect(info).toMatchObject({ version: VERSION, state: 'ready' });
    expect(info.files).toEqual([
      { system: 'windows-x64', file: 'LocalCommentary-windows-x64.exe', size: 3 },
      { system: 'linux-x64', file: 'local-commentary-linux-x64', size: 4 },
    ]);

    const res = await fetch(`${base}/download/local-commentary/LocalCommentary-windows-x64.exe`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="LocalCommentary-windows-x64.exe"');
    expect(res.headers.get('content-length')).toBe('3');
    expect(await res.text()).toBe('exe');
    // Only the program files are served.
    expect((await fetch(`${base}/download/local-commentary/VERSION`)).status).toBe(404);
    expect((await fetch(`${base}/download/local-commentary/..%2F..%2Fpackage.json`)).status).toBe(404);
    expect((await fetch(`${base}/download/local-commentary/local-commentary-linux-arm64`)).status).toBe(503);
  });

  test('rebuilds files of another version', async () => {
    const { root, dist, buildCommand } = fakeRoot();
    fs.writeFileSync(path.join(dist, 'LocalCommentary-windows-x64.exe'), 'old');
    fs.writeFileSync(path.join(dist, 'VERSION'), '0.0.1\n');
    const d = createDownloads({ root, env: { LOCAL_COMMENTARY_DOWNLOADS: 'build' }, buildCommand, log: () => {} });
    d.start();
    expect(d.info().state).toBe('building');
    await waitFor(() => d.info().state !== 'building');
    expect(d.info().state).toBe('ready');
    expect(fs.readFileSync(path.join(dist, 'LocalCommentary-windows-x64.exe'), 'utf8')).toBe('exe');
  });

  test('serve mode offers only what is built; off offers nothing', async () => {
    const { root, dist, buildCommand } = fakeRoot();
    const serveOnly = createDownloads({ root, env: {}, buildCommand, log: () => {} });
    serveOnly.start();
    expect(serveOnly.info()).toMatchObject({ state: 'missing', files: [] });

    fs.writeFileSync(path.join(dist, 'local-commentary-linux-x64'), 'elf!');
    fs.writeFileSync(path.join(dist, 'VERSION'), `${VERSION}\n`);
    serveOnly.start();
    expect(serveOnly.info().files.map((f) => f.system)).toEqual(['linux-x64']);

    const off = createDownloads({ root, env: { LOCAL_COMMENTARY_DOWNLOADS: 'off' }, buildCommand, log: () => {} });
    off.start();
    expect(off.info()).toMatchObject({ state: 'off', files: [] });
  });

  test('a failed build is reported and retried later', async () => {
    const { root, buildCommand } = fakeRoot({ fail: true });
    const d = createDownloads({ root, env: { OSC_HOSTNAME: 'x.osaas.io' }, buildCommand, log: () => {}, retryMs: 300 });
    expect(d.mode).toBe('build');
    d.start();
    await waitFor(() => d.info().state !== 'building');
    expect(d.info()).toMatchObject({ state: 'failed', error: 'no network' });
    d.start();
    expect(d.info().state).toBe('failed'); // not before the wait is over
    await new Promise((r) => setTimeout(r, 350));
    d.start();
    expect(d.info().state).toBe('building');
    // Let the retry finish: Windows cannot delete the folder its build runs in.
    await waitFor(() => d.info().state !== 'building');
  });
});
