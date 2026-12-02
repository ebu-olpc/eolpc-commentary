// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Producer sign-in (OpenID Connect): allowlist and session end time, and the
 * whole flow through the real server against a fake provider. Also checks that
 * commentator links and Companion tokens keep working without a sign-in.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { isAllowed, nextCutoff, parseAllowlist } from '../server/login.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

describe('allowlist', () => {
  const list = parseAllowlist(' @Example.com, boss@partner.org ;@sub.example.com');
  test.each([
    ['anna@example.com', true],
    ['ANNA@EXAMPLE.COM', true],
    ['boss@partner.org', true],
    ['x@sub.example.com', true],
    ['other@partner.org', false],
    ['anna@example.com.evil.net', false],
    ['anna@notexample.com', false],
    ['@example.com', false],
    ['', false],
  ])('%s → %s', (email, allowed) => expect(isAllowed(list, email)).toBe(allowed));
  test('empty list allows nobody', () => expect(isAllowed(parseAllowlist(''), 'a@b.c')).toBe(false));
});

describe('session end time', () => {
  const at = (s) => new Date(s).getTime();
  test('next 04:00 in Helsinki (summer time, UTC+3)', () => {
    expect(new Date(nextCutoff(at('2026-10-19T09:00:00Z'), '04:00', 'Europe/Helsinki')).toISOString()).toBe('2026-10-20T01:00:00.000Z');
  });
  test('across the change to winter time (UTC+2)', () => {
    expect(new Date(nextCutoff(at('2026-10-24T20:00:00Z'), '04:00', 'Europe/Helsinki')).toISOString()).toBe('2026-10-25T02:00:00.000Z');
  });
  test('less than an hour before the cutoff: the one after', () => {
    expect(new Date(nextCutoff(at('2026-10-20T00:30:00Z'), '04:00', 'Europe/Helsinki')).toISOString()).toBe('2026-10-21T01:00:00.000Z');
  });
  test('UTC', () => {
    expect(new Date(nextCutoff(at('2026-10-19T03:59:00Z'), '04:00', 'UTC')).toISOString()).toBe('2026-10-20T04:00:00.000Z');
  });
});

/** Fake OpenID provider: the test decides who signs in by registering a code. */
function fakeProvider() {
  const codes = new Map();
  let base = '';
  const unsigned = (claims) =>
    `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const p = new URL(req.url, 'http://x').pathname;
    const send = (s, o) => {
      res.writeHead(s, { 'content-type': 'application/json' });
      res.end(JSON.stringify(o));
    };
    if (p === '/.well-known/openid-configuration') {
      return send(200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token` });
    }
    if (p === '/token' && req.method === 'POST') {
      const f = new URLSearchParams(body);
      const c = codes.get(f.get('code'));
      codes.delete(f.get('code'));
      const challenge = crypto.createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
      if (!c || f.get('client_secret') !== 'csecret' || f.get('client_id') !== 'cid' || challenge !== c.challenge || f.get('redirect_uri') !== c.redirectUri) {
        return send(400, { error: 'invalid_grant' });
      }
      return send(200, {
        id_token: unsigned({ iss: base, aud: 'cid', exp: Math.floor(Date.now() / 1000) + 300, nonce: c.nonce, email: c.email, email_verified: c.verified ?? true, ...c.extra }),
      });
    }
    // Answers the server's EOLPC / intercom calls (nothing to do in this test).
    if (p === '/api/v1/productions') return send(200, []);
    send(404, { error: `fake: ${p}` });
  });
  return { server, codes, setBase: (b) => (base = b) };
}

describe('producer sign-in end-to-end', () => {
  let idp, base, dataDir, srv;
  let log = '';

  beforeAll(async () => {
    idp = fakeProvider();
    const idpPort = await freePort();
    idp.setBase(`http://127.0.0.1:${idpPort}`);
    await new Promise((r) => idp.server.listen(idpPort, '127.0.0.1', r));
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commentary-login-'));
    srv = spawn(process.execPath, ['server/index.mjs'], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        EOLPC_URL: `http://127.0.0.1:${idpPort}`,
        INTERCOM_URL: `http://127.0.0.1:${idpPort}`,
        PRODUCER_KEY: 'pk',
        BRIDGE_TOKEN: 'bt',
        PORT: String(port),
        APP_URL: base,
        DATA_DIR: dataDir,
        OIDC_ISSUER: `http://127.0.0.1:${idpPort}`,
        OIDC_CLIENT_ID: 'cid',
        OIDC_CLIENT_SECRET: 'csecret',
        OIDC_NAME: 'Test',
        PRODUCER_EMAILS: '@example.com,guest@partner.org',
        PRODUCER_TIMEZONE: 'Europe/Helsinki',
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
  }, 30_000);

  afterAll(async () => {
    if (srv && srv.exitCode === null) {
      await new Promise((r) => {
        srv.once('exit', r);
        srv.kill();
      });
    }
    idp?.server.close();
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const cookiesOf = (res) => Object.fromEntries(res.headers.getSetCookie().map((c) => c.split(';')[0].split('=')));
  const cookieHeader = (jar) => Object.entries(jar).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; ');

  /** Runs /auth/login → (provider) → /auth/callback; returns the callback response. */
  async function signIn(email, { verified, tamperState = false, extra } = {}) {
    const start = await fetch(`${base}/auth/login`, { redirect: 'manual' });
    expect(start.status).toBe(302);
    const to = new URL(start.headers.get('location'));
    const q = to.searchParams;
    expect(q.get('client_id')).toBe('cid');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('scope')).toBe('openid email profile');
    const code = crypto.randomBytes(8).toString('hex');
    idp.codes.set(code, { email, verified, extra, nonce: q.get('nonce'), challenge: q.get('code_challenge'), redirectUri: q.get('redirect_uri') });
    const state = tamperState ? 'forged' : q.get('state');
    return fetch(`${base}/auth/callback?code=${code}&state=${state}`, {
      redirect: 'manual',
      headers: { cookie: cookieHeader(cookiesOf(start)) },
    });
  }
  const errorOf = (res) => new URL(res.headers.get('location'), base).searchParams.get('login_error');

  test('sign-in, allowlist, emergency key, and links outside the sign-in', async () => {
    let r = await fetch(`${base}/auth/status`);
    expect(await r.json()).toEqual({ enabled: true, name: 'Test', user: null });
    expect((await fetch(`${base}/producer-api/productions`)).status).toBe(401);

    // ---- allowed address → session cookie ----
    r = await signIn('Anna@Example.com');
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/producer');
    const jar = cookiesOf(r);
    expect(jar.producer_session).toBeTruthy();
    const setCookie = r.headers.getSetCookie().find((c) => c.startsWith('producer_session='));
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Lax/);
    const S = { cookie: cookieHeader({ producer_session: jar.producer_session }), 'content-type': 'application/json' };
    expect(await (await fetch(`${base}/auth/status`, { headers: S })).json()).toMatchObject({ user: 'anna@example.com' });
    r = await fetch(`${base}/producer-api/info`, { headers: S });
    expect(r.status).toBe(200);
    expect((await r.json()).user).toBe('anna@example.com');
    expect((await fetch(`${base}/producer-api/productions`, { headers: S })).status).toBe(200);
    expect(log).toMatch(/\[login\] anna@example\.com signed in/);

    // ---- a link made while signed in works with no sign-in at all ----
    r = await fetch(`${base}/producer-api/commentator-token`, { method: 'POST', headers: S, body: JSON.stringify({ position: 'com1', expiresInS: 3600 }) });
    expect(r.status).toBe(200);
    const link = await r.json();
    expect(log).toMatch(/\[producer\] anna@example\.com: POST \/producer-api\/commentator-token/);
    r = await fetch(`${base}/commentator-api/companion`, { headers: { 'x-commentator-token': link.token } });
    expect(r.status).toBe(200);
    expect((await fetch(`${base}/api/com1/state?token=${encodeURIComponent(link.companionToken)}`)).status).toBe(200);
    // …but gives no producer access.
    expect((await fetch(`${base}/producer-api/productions`, { headers: { 'x-commentator-token': link.token } })).status).toBe(401);

    // ---- refused sign-ins ----
    r = await signIn('mallory@elsewhere.net');
    expect(errorOf(r)).toMatch(/may not use the producer page/);
    expect(cookiesOf(r).producer_session).toBeUndefined();
    expect(errorOf(await signIn('anna@example.com', { verified: false }))).toMatch(/not a verified address/);
    expect(errorOf(await signIn('anna@example.com', { tamperState: true }))).toMatch(/expired or was started in another browser/);
    expect(errorOf(await signIn('anna@example.com', { extra: { aud: 'someone-else' } }))).toMatch(/could not be verified/);
    expect(errorOf(await signIn('anna@example.com', { extra: { iss: 'https://evil.example' } }))).toMatch(/could not be verified/);
    expect(errorOf(await fetch(`${base}/auth/callback?error=access_denied`, { redirect: 'manual' }))).toMatch(/cancelled or refused/);
    expect((await signIn('guest@partner.org')).headers.get('location')).toBe('/producer');

    // ---- a forged or altered session cookie is refused ----
    const [body] = jar.producer_session.split('.');
    const forged = `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url')), email: 'x@example.com' })).toString('base64url')}.${jar.producer_session.split('.')[1]}`;
    expect((await fetch(`${base}/producer-api/productions`, { headers: { cookie: `producer_session=${forged}` } })).status).toBe(401);

    // ---- the producer key still works (emergency key) ----
    expect((await fetch(`${base}/producer-api/productions`, { headers: { 'x-producer-key': 'pk' } })).status).toBe(200);
    expect((await fetch(`${base}/producer-api/productions`, { headers: { 'x-producer-key': 'wrong' } })).status).toBe(401);

    // ---- sign out clears the cookie ----
    r = await fetch(`${base}/auth/logout`, { method: 'POST', headers: S });
    expect(r.headers.getSetCookie().find((c) => c.startsWith('producer_session='))).toMatch(/Max-Age=0/);
    expect(log).toMatch(/Producer sign-in: Test, allowed @example\.com, guest@partner\.org, signed in until 04:00 Europe\/Helsinki/);
  }, 60_000);
});
