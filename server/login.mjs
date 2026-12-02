// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Producer sign-in with OpenID Connect: Google, Microsoft Entra ID, Okta,
 * Keycloak, Auth0 or any other provider with a discovery document.
 *
 *   /auth/login     → the provider (authorization code flow with PKCE)
 *   /auth/callback  ← the provider; checks state, nonce, issuer, audience and the
 *                     allowlist, then sets the session cookie
 *   /auth/logout    POST, clears the session cookie
 *   /auth/status    { enabled, name, user } for the producer page
 *
 * Env:
 *   OIDC_ISSUER            e.g. https://accounts.google.com (its /.well-known/openid-configuration is read)
 *   OIDC_CLIENT_ID, OIDC_CLIENT_SECRET
 *   OIDC_NAME              shown on the button ("Sign in with <name>"), optional
 *   PRODUCER_EMAILS        who may sign in: "@example.com" (a domain) and/or full addresses, comma separated
 *   PRODUCER_SESSION_UNTIL sessions end at this local time, HH:MM (default 04:00)
 *   PRODUCER_TIMEZONE      time zone of that time (default TZ, else UTC), e.g. Europe/Helsinki
 *
 * The redirect URI to register with the provider is <APP_URL>/auth/callback.
 *
 * The ID token comes straight from the provider's token endpoint over TLS, so
 * its claims are checked but its signature is not (OpenID Connect Core 3.1.3.7).
 * Sessions are signed cookies, checked against the allowlist on every request;
 * signing out clears the cookie in that browser. Changing INSTANCE_SECRET ends
 * every session.
 */
import crypto from 'node:crypto';

const HOUR = 3_600_000;
const LOGIN_MS = 10 * 60_000;
const SESSION_COOKIE = 'producer_session';
const LOGIN_COOKIE = 'producer_login';

/** "@a.com, b@c.com" → { domains, emails } (lower case). */
export function parseAllowlist(value) {
  const domains = new Set();
  const emails = new Set();
  for (const entry of String(value ?? '').split(/[\s,;]+/)) {
    const e = entry.trim().toLowerCase();
    if (!e) continue;
    if (e.startsWith('@')) domains.add(e.slice(1));
    else emails.add(e);
  }
  return { domains, emails };
}

export function isAllowed(list, email) {
  const e = String(email ?? '').toLowerCase();
  const at = e.lastIndexOf('@');
  if (at < 1) return false;
  return list.emails.has(e) || list.domains.has(e.slice(at + 1));
}

/** Local time minus UTC, in ms, at the moment `ms` in `timeZone`. */
function tzOffset(ms, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** The next HH:MM in `timeZone` at least an hour after `now`. */
export function nextCutoff(now, hhmm, timeZone) {
  const [H, M] = hhmm.split(':').map(Number);
  const local = new Date(now + tzOffset(now, timeZone));
  for (let add = 0; ; add++) {
    const wall = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + add, H, M);
    // Twice, so a daylight saving change between now and then is accounted for.
    const t = wall - tzOffset(wall - tzOffset(wall, timeZone), timeZone);
    if (t - now >= HOUR) return t;
  }
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const randomId = () => b64url(crypto.randomBytes(32));

/**
 * @param {object} opts
 * @param {NodeJS.ProcessEnv} opts.env
 * @param {string} opts.appUrl   public base URL (redirect URI = appUrl + /auth/callback)
 * @param {string} opts.key      signing key for the cookies
 * @param {(msg: string) => void} opts.log
 * @param {() => number} [opts.now]
 */
export function createLogin({ env, appUrl, key, log, now = () => Date.now() }) {
  const issuer = (env.OIDC_ISSUER ?? '').replace(/\/+$/, '');
  const enabled = !!issuer;
  const name = env.OIDC_NAME || '';
  const allow = parseAllowlist(env.PRODUCER_EMAILS);
  const until = env.PRODUCER_SESSION_UNTIL || '04:00';
  const timeZone = env.PRODUCER_TIMEZONE || env.TZ || 'UTC';
  const redirectUri = `${appUrl}/auth/callback`;
  const secure = appUrl.startsWith('https://');

  if (enabled) {
    if (!env.OIDC_CLIENT_ID || !env.OIDC_CLIENT_SECRET) throw new Error('OIDC_ISSUER is set, so OIDC_CLIENT_ID and OIDC_CLIENT_SECRET are needed too.');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(until)) throw new Error(`PRODUCER_SESSION_UNTIL must be HH:MM, e.g. 04:00 (got ${JSON.stringify(until)}).`);
    try {
      tzOffset(0, timeZone);
    } catch {
      throw new Error(`PRODUCER_TIMEZONE is not a time zone: ${JSON.stringify(timeZone)} (e.g. Europe/Helsinki).`);
    }
  }

  const sign = (claims) => {
    const body = b64url(JSON.stringify(claims));
    return `${body}.${crypto.createHmac('sha256', key).update(body).digest('base64url')}`;
  };
  const verify = (value, kind) => {
    const [body, mac] = String(value ?? '').split('.');
    if (!body || !mac) return null;
    const expected = Buffer.from(crypto.createHmac('sha256', key).update(body).digest('base64url'));
    const given = Buffer.from(mac);
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
    try {
      const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
      return claims.k === kind && claims.exp > now() ? claims : null;
    } catch {
      return null;
    }
  };

  const cookie = (cname, value, { maxAgeMs, path = '/' }) =>
    `${cname}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${Math.max(0, Math.floor(maxAgeMs / 1000))}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;

  /** @type {Promise<any> | null} */
  let discovery = null;
  function provider() {
    discovery ??= (async () => {
      const res = await fetch(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`discovery: HTTP ${res.status} from ${issuer}`);
      const doc = await res.json();
      if (!doc.authorization_endpoint || !doc.token_endpoint) throw new Error(`discovery: ${issuer} has no authorization or token endpoint`);
      return doc;
    })().catch((err) => {
      discovery = null; // try again on the next sign-in
      throw err;
    });
    return discovery;
  }

  /** The signed-in producer's email, or null. */
  function user(req) {
    if (!enabled) return null;
    const claims = verify(parseCookies(req.headers.cookie)[SESSION_COOKIE], 'ses');
    return claims && isAllowed(allow, claims.email) ? claims.email : null;
  }

  const redirect = (res, location, cookies = []) => {
    res.writeHead(302, { location, 'cache-control': 'no-store', 'set-cookie': cookies });
    res.end();
  };
  const backWithError = (res, message) =>
    redirect(res, `/producer?login_error=${encodeURIComponent(message)}`, [cookie(LOGIN_COOKIE, '', { maxAgeMs: 0, path: '/auth' })]);

  async function start(res) {
    const doc = await provider();
    const state = randomId();
    const nonce = randomId();
    const verifier = randomId();
    const url = new URL(doc.authorization_endpoint);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: env.OIDC_CLIENT_ID,
      redirect_uri: redirectUri,
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString();
    const pending = sign({ k: 'login', state, nonce, verifier, exp: now() + LOGIN_MS });
    redirect(res, url.toString(), [cookie(LOGIN_COOKIE, pending, { maxAgeMs: LOGIN_MS, path: '/auth' })]);
  }

  async function callback(req, res, url) {
    const pending = verify(parseCookies(req.headers.cookie)[LOGIN_COOKIE], 'login');
    const params = url.searchParams;
    if (params.get('error')) return backWithError(res, `Sign-in was cancelled or refused (${params.get('error')}).`);
    if (!pending || !params.get('state') || params.get('state') !== pending.state) {
      return backWithError(res, 'Sign-in expired or was started in another browser. Try again.');
    }
    const doc = await provider();
    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.get('code') ?? '',
      redirect_uri: redirectUri,
      code_verifier: pending.verifier,
      client_id: env.OIDC_CLIENT_ID,
    });
    const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
    const methods = doc.token_endpoint_auth_methods_supported;
    if (Array.isArray(methods) && !methods.includes('client_secret_post') && methods.includes('client_secret_basic')) {
      const id = encodeURIComponent(env.OIDC_CLIENT_ID);
      headers.authorization = `Basic ${Buffer.from(`${id}:${encodeURIComponent(env.OIDC_CLIENT_SECRET)}`).toString('base64')}`;
    } else {
      form.set('client_secret', env.OIDC_CLIENT_SECRET);
    }
    const tokenRes = await fetch(doc.token_endpoint, { method: 'POST', headers, body: form, signal: AbortSignal.timeout(15_000) });
    const tokens = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokens.id_token) {
      log(`token exchange failed: HTTP ${tokenRes.status} ${tokens.error ?? ''} ${tokens.error_description ?? ''}`.trim());
      return backWithError(res, 'The sign-in provider did not accept the sign-in. See the server log.');
    }

    let claims;
    try {
      claims = JSON.parse(Buffer.from(tokens.id_token.split('.')[1], 'base64url').toString());
    } catch {
      return backWithError(res, 'The sign-in provider sent an unreadable ID token.');
    }
    const aud = [].concat(claims.aud ?? []);
    const problem =
      claims.iss !== (doc.issuer ?? issuer) ? `issuer ${claims.iss}`
        : !aud.includes(env.OIDC_CLIENT_ID) || (aud.length > 1 && claims.azp !== env.OIDC_CLIENT_ID) ? 'audience'
          : !(claims.exp * 1000 > now()) ? 'expired'
            : claims.nonce !== pending.nonce ? 'nonce'
              : null;
    if (problem) {
      log(`ID token rejected (${problem})`);
      return backWithError(res, 'The sign-in could not be verified. Try again.');
    }

    const email = String(claims.email ?? '').toLowerCase();
    if (!email) return backWithError(res, 'The sign-in provider did not give an email address.');
    if (claims.email_verified === false || claims.email_verified === 'false') {
      return backWithError(res, `${email} is not a verified address.`);
    }
    if (!isAllowed(allow, email)) {
      log(`${email} refused: not in PRODUCER_EMAILS`);
      return backWithError(res, `${email} may not use the producer page.`);
    }

    const exp = nextCutoff(now(), until, timeZone);
    log(`${email} signed in, until ${new Date(exp).toISOString()}`);
    redirect(res, '/producer', [
      cookie(LOGIN_COOKIE, '', { maxAgeMs: 0, path: '/auth' }),
      cookie(SESSION_COOKIE, sign({ k: 'ses', email, exp }), { maxAgeMs: exp - now() }),
    ]);
  }

  /** Handles /auth/*; returns false for paths it does not know. */
  async function route(req, res, url) {
    const json = (status, body, cookies = []) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'set-cookie': cookies });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/auth/status' && req.method === 'GET') {
      return json(200, { enabled, name, user: user(req) });
    }
    if (url.pathname === '/auth/logout' && req.method === 'POST') {
      const who = user(req);
      if (who) log(`${who} signed out`);
      return json(200, { ok: true }, [cookie(SESSION_COOKIE, '', { maxAgeMs: 0 })]);
    }
    if (!enabled) return json(404, { error: 'producer sign-in is not configured (OIDC_ISSUER)' });
    try {
      if (url.pathname === '/auth/login' && req.method === 'GET') return await start(res);
      if (url.pathname === '/auth/callback' && req.method === 'GET') return await callback(req, res, url);
    } catch (err) {
      log(`sign-in failed: ${err.message}`);
      return backWithError(res, `Sign-in failed: ${err.message}`);
    }
    return json(404, { error: 'not found' });
  }

  return {
    enabled,
    route,
    user,
    describe: () =>
      `${name || issuer}, allowed ${[...allow.domains].map((d) => `@${d}`).concat([...allow.emails]).join(', ') || 'nobody (PRODUCER_EMAILS is empty)'}, signed in until ${until} ${timeZone}`,
    nobodyAllowed: enabled && !allow.domains.size && !allow.emails.size,
  };
}
