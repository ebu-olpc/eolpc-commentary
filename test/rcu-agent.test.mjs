// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

// The unit agent (unit/rcu-agent.py) in dry-run mode: it logs power actions instead of running them.
const PYTHON = ['python3', 'python'].find((p) => spawnSync(p, ['--version']).status === 0);
const SERVER = 'https://commentary.example';
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

describe.skipIf(!PYTHON)('unit agent: restart / shut down from the unit screen', () => {
  let agent;
  let base;
  let out = '';
  beforeAll(async () => {
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    agent = spawn(PYTHON, ['unit/rcu-agent.py'], { env: { ...process.env, RCU_AGENT_PORT: String(port), RCU_SERVER: `${SERVER}/`, RCU_AGENT_DRY_RUN: '1' } });
    agent.stdout.on('data', (d) => (out += d));
    agent.stderr.on('data', (d) => (out += d));
    // Python can take a while to start while the other test files run in parallel.
    for (let i = 0; i < 200 && !out.includes('rcu-agent on'); i++) await new Promise((r) => setTimeout(r, 100));
    if (!out.includes('rcu-agent on')) throw new Error(`the agent did not start: ${out}`);
  }, 30_000);
  afterAll(() => agent?.kill());

  const call = (path, origin, method = 'GET') => fetch(`${base}${path}`, { method, headers: origin === undefined ? {} : { Origin: origin } });

  test('the server and the start page (Origin null) see the unit; other sites and no Origin do not', async () => {
    const res = await call('/unit', SERVER);
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(SERVER);
    expect((await res.json()).unit).toBeTruthy();
    expect((await call('/unit', 'null')).status).toBe(200);
    const other = await call('/unit', 'https://evil.example');
    expect(other.status).toBe(403);
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
    expect((await call('/unit')).status).toBe(403);
  });

  test("Chrome's local-network preflight is answered for the server only", async () => {
    const ok = await call('/power/shutdown', SERVER, 'OPTIONS');
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-private-network')).toBe('true');
    expect((await call('/power/shutdown', 'https://evil.example', 'OPTIONS')).status).toBe(403);
  });

  test('power actions: refused for other sites, accepted (202) for the server', async () => {
    expect((await call('/power/shutdown', 'https://evil.example', 'POST')).status).toBe(403);
    expect((await call('/power/restart', undefined, 'POST')).status).toBe(403);
    expect(out).not.toContain('dry run');
    expect((await call('/power/restart', SERVER, 'POST')).status).toBe(202);
    expect((await call('/power/shutdown', 'null', 'POST')).status).toBe(202);
    await new Promise((r) => setTimeout(r, 200));
    expect(out).toContain('dry run: systemctl reboot');
    expect(out).toContain('dry run: systemctl poweroff');
    expect((await call('/power/sleep', SERVER, 'POST')).status).toBe(404);
  });
});
