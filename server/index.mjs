#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Commentary server: serves the built web app, proxies the parts of EOLPC
 * and Open Intercom the browser needs (same origin, so no CORS problems), mints
 * OSC Service Access Tokens server side, prepares and cleans up the productions
 * prepared on the producer page, and hosts the Bitfocus Companion bridge.
 * Media never passes through it: browsers talk WebRTC to EOLPC and the
 * intercom's media bridge directly. One server serves any number of shows.
 * A production is either in EOLPC or a local SRT production, whose media
 * runs through Local commentary (local-commentary/) on each commentator's
 * computer, or a WebRTC gateway production, whose pages connect straight to
 * a remote WHIP/WHEP gateway (docs/WEBRTC-GATEWAY.md); a server with only
 * those needs no EOLPC_URL.
 *
 * Who may do what:
 *   producer     signed in with OpenID Connect and on PRODUCER_EMAILS (when
 *                OIDC_ISSUER is set, see login.mjs), or holds the producer key
 *                (auto-generated per instance unless PRODUCER_KEY is set; a
 *                ready-made producer link is logged at start)
 *   commentator  holds a commentator token (signed by this instance, expiring,
 *                bound to one production, position and intercom production)
 *                plus an EOLPC invite
 *   Companion    a Companion token (one position of one production, issued with
 *                each link), or the bridge token (any position; BRIDGE_TOKEN)
 *
 * Env:
 *   EOLPC_URL     https://<tenant>-<name>.eyevinn-open-live.auto.<env>.osaas.io
 *   INTERCOM_URL      https://<tenant>-<name>.eyevinn-intercom-manager.auto.<env>.osaas.io
 *   OSC_PAT           OSC Personal Access Token (falls back to OSC_ACCESS_TOKEN)
 *   EOLPC_API_KEY, INTERCOM_API_KEY, EOLPC_AUTH_HEADER, INTERCOM_AUTH_HEADER
 *                     self-hosted upstreams: fixed credentials sent instead of an OSC
 *                     token (upstream-auth.mjs)
 *   PRODUCTIONS_DB_URL       CouchDB holding the production presets (+ PRODUCTIONS_DB_USER,
 *                            _PASSWORD, _NAME); without it presets live in productions.json
 *   PRODUCTION_RETENTION_DAYS  delete a production this many days after its broadcast (default 7)
 *   INSTANCE_SECRET   seed for the derived keys (default: generated once into .instance-secret)
 *   PRODUCER_KEY      override the derived producer key
 *   OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, OIDC_NAME, PRODUCER_EMAILS,
 *   PRODUCER_SESSION_UNTIL, PRODUCER_TIMEZONE   producer sign-in (optional, login.mjs)
 *   BRIDGE_TOKEN      override the derived Companion bridge token
 *   APP_URL           public base URL, for the logged producer link (default https://$OSC_HOSTNAME)
 *   PORT              default 8080
 *   STATIC_DIR        default ./dist
 *   DATA_DIR          folder for .instance-secret, productions.json and the production cache (default .)
 *   LIFECYCLE_TICK_MS how often due productions are prepared/activated/deleted (default 60000)
 *   LOCAL_COMMENTARY_DOWNLOADS  build | serve | off: the Local commentary program files (downloads.mjs)
 *   <secret>_FROM     fetch a secret setting from a secret manager instead (secrets.mjs)
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { createDownloads } from './downloads.mjs';
import { createLifecycle } from './lifecycle.mjs';
import { CONTROL_COMMANDS, cleanPatch, sameOrigin } from './control.mjs';
import { createLogin } from './login.mjs';
import { DEFAULT_NTP_SERVERS, createNtpClock } from './ntp.mjs';
import { openProductionStore, StoreError } from './productions.mjs';
import {
  deriveKeys,
  issueCommentatorToken,
  issueCompanionToken,
  loadInstanceSecret,
  safeEqual,
  verifyCommentatorToken,
  verifyCompanionToken,
} from './auth.mjs';
import { loadSecrets } from './secrets.mjs';
import { allUpstreamAuth, describeUpstreamAuth } from './upstream-auth.mjs';

// Secrets named by X_FROM (secret manager, file or command) are fetched before anything reads env.
try {
  const loaded = loadSecrets(process.env);
  if (loaded.length) console.log(`Secrets loaded from a secret manager: ${loaded.join(', ')}`);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
const env = process.env;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(env.PORT || 8080);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`PORT must be a number between 1 and 65535 (got ${JSON.stringify(env.PORT)}). Fix it in .env.`);
  process.exit(1);
}
// OPEN_LIVE_URL is the setting's earlier name, still read (e.g. OSC config services made before the rename).
const EOLPC_URL = (env.EOLPC_URL ?? env.OPEN_LIVE_URL ?? '').replace(/\/+$/, '');
const INTERCOM_URL = (env.INTERCOM_URL ?? '').replace(/\/+$/, '');
// A long-lived PAT in OSC_PAT is preferred: when a config service is bound, OSC
// Web Runner replaces OSC_ACCESS_TOKEN with a token that expires after 1 hour.
const OSC_PAT = env.OSC_PAT || env.OSC_ACCESS_TOKEN || '';
// Self-hosted upstreams: a fixed API key and/or gateway header instead of OSC tokens.
let UPSTREAM_AUTH;
try {
  UPSTREAM_AUTH = allUpstreamAuth(env);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
const STATIC_DIR = path.resolve(ROOT, env.STATIC_DIR ?? 'dist');
// Where .instance-secret, productions.json and the production cache live.
const DATA_DIR = path.resolve(ROOT, env.DATA_DIR ?? '.');
const OSC_TOKEN_URL = env.OSC_TOKEN_URL ?? 'https://token.svc.prod.osaas.io/servicetoken';
const APP_URL = (env.APP_URL || (env.OSC_HOSTNAME ? `https://${env.OSC_HOSTNAME}` : `http://localhost:${PORT}`)).replace(/\/+$/, '');
const RETENTION_DAYS = Number(env.PRODUCTION_RETENTION_DAYS || 7);
const TICK_MS = Number(env.LIFECYCLE_TICK_MS || 60_000);

const instanceSecret = loadInstanceSecret(DATA_DIR, env);
const { producerKey: PRODUCER_KEY, bridgeToken: BRIDGE_TOKEN, signingKey, loginKey } = deriveKeys(instanceSecret.secret, env);
const MAX_LINK_SECONDS = 7 * 86400;

let login;
try {
  login = createLogin({ env, appUrl: APP_URL, key: loginKey, log: (m) => console.log(`[login] ${m}`) });
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// OSC Service Access Tokens (valid 1h; refresh after 50 min or on 401)

/** @type {Map<string, {token: string, at: number}>} */
const satCache = new Map();

async function serviceToken(serviceId, force = false) {
  if (!OSC_PAT) return '';
  const cached = satCache.get(serviceId);
  if (!force && cached && Date.now() - cached.at < 50 * 60_000) return cached.token;
  const res = await fetch(OSC_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-pat-jwt': `Bearer ${OSC_PAT}` },
    body: JSON.stringify({ serviceId }),
  });
  if (!res.ok) throw new Error(`OSC token for ${serviceId}: HTTP ${res.status} ${await res.text()}`);
  const { token } = await res.json();
  satCache.set(serviceId, { token, at: Date.now() });
  return token;
}

const UPSTREAMS = {
  ol: { base: () => EOLPC_URL, serviceId: 'eyevinn-open-live' },
  ic: { base: () => INTERCOM_URL, serviceId: 'eyevinn-intercom-manager' },
};

/** Whether calls to this upstream use a fixed key/header (self-hosted) rather than an OSC SAT. */
const fixedAuth = (up) => Object.keys(UPSTREAM_AUTH[up]).length > 0;

/** Auth headers for a server-side call: the fixed ones, else a SAT (refreshed when force). */
async function authHeaders(up, force) {
  if (fixedAuth(up)) return { ...UPSTREAM_AUTH[up] };
  const sat = await serviceToken(UPSTREAMS[up].serviceId, force);
  return sat ? { authorization: `Bearer ${sat}` } : {};
}

/** Retry once with a fresh SAT on 401 (only when OSC tokens are in use). */
const retriesOn401 = (up) => !fixedAuth(up) && !!OSC_PAT;

/** Server-side call to EOLPC or the intercom with its credentials. */
async function upstreamCall(up, method, upstreamPath, body) {
  const { base } = UPSTREAMS[up];
  if (!base()) throw new Error(`${up === 'ol' ? 'EOLPC_URL' : 'INTERCOM_URL'} is not configured on this server`);
  const send = async (force) =>
    fetch(`${base()}${upstreamPath}`, {
      method,
      headers: {
        ...(await authHeaders(up, force)),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  const res = await send(false);
  return res.status === 401 && retriesOn401(up) ? send(true) : res;
}

// ---------------------------------------------------------------------------
// Productions

const productionStore = openProductionStore(DATA_DIR, env);
const lifecycle = createLifecycle({
  store: productionStore,
  call: upstreamCall,
  retentionDays: RETENTION_DAYS,
  log: (m) => console.log(`[production] ${m}`),
  onActivated: () => (eolpcCache.at = 0),
  onStopped: (id) => sendToProduction(id, { type: 'stopped' }),
});

/** Runs work nobody waits for; its failure is logged, never fatal. */
const background = (promise) => promise.catch((err) => console.error(`[production] ${err.message ?? err}`));

// Last resort: a stray rejection must not take every show down with it.
process.on('unhandledRejection', (err) => console.error('Unhandled error:', err));

/** Status of every EOLPC production, cached for 10 s. */
const eolpcCache = { at: 0, byId: {} };
async function eolpcStatus() {
  if (Date.now() - eolpcCache.at < 10_000 || !EOLPC_URL) return eolpcCache.byId;
  try {
    const res = await upstreamCall('ol', 'GET', '/api/v1/productions');
    if (res.ok) {
      const body = await res.json();
      const list = Array.isArray(body) ? body : (body.productions ?? []);
      eolpcCache.byId = Object.fromEntries(
        list.map((p) => [p.id ?? p._id, { status: p.status }]),
      );
      eolpcCache.at = Date.now();
    }
  } catch {
    /* keep the last known state */
  }
  return eolpcCache.byId;
}

// ---------------------------------------------------------------------------
// Caller identity

/** Who the producer is: their email when signed in, "producer key", or null. */
const producerOf = (req) => (safeEqual(req.headers['x-producer-key'], PRODUCER_KEY) ? 'producer key' : login.user(req));
const isProducer = (req) => !!producerOf(req);
/** Logs producer changes with who made them; reads are not logged. */
const logChange = (req, what) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') console.log(`[producer] ${producerOf(req)}: ${req.method} ${what}`);
};
// A link stops working when its production is deleted. Links without a
// production (made in manual mode) only expire.
const knownProduction = (prd) => prd === undefined || lifecycle.presets.some((p) => p.id === prd);
const commentatorClaims = (token) => {
  const claims = verifyCommentatorToken(signingKey, token);
  return claims && knownProduction(claims.prd) ? claims : null;
};
const companionClaims = (token) => {
  const claims = verifyCompanionToken(signingKey, token);
  return claims && knownProduction(claims.prd) ? claims : null;
};
/** Bridge channel of one position of one production ("-" = no production). */
const channelOf = (prd, pos) => `${prd ?? '-'}/${pos}`;

// ---------------------------------------------------------------------------
// Proxy rules. Anything not listed is refused, so the browser can never use the
// server's OSC credentials for arbitrary calls.
//
// auth: 'guest'        pass the caller's Authorization (EOLPC invite token) through;
//                      the OSC gate lets /api/v1/guests/* in without a SAT.
//       'commentator'  producer key, or a commentator token passing `allow`.
//       'producer'     producer key only.
// Every rule except 'guest' gets the OSC SAT injected (or the fixed key/header of a
// self-hosted upstream, upstream-auth.mjs).

const RULES = [
  // EOLPC — commentator (guest) side
  { up: 'ol', methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], re: /^\/api\/v1\/guests\/[\w-]+(\/.*)?$/, auth: 'guest' },
  { up: 'ol', methods: ['GET'], re: /^\/api\/v1\/ice-servers$/, auth: 'commentator' },
  // EOLPC — producer side
  { up: 'ol', methods: ['GET'], re: /^\/api\/v1\/productions$/, auth: 'producer' },
  { up: 'ol', methods: ['GET'], re: /^\/api\/v1\/productions\/[\w-]+$/, auth: 'producer' },
  { up: 'ol', methods: ['GET'], re: /^\/api\/v1\/productions\/[\w-]+\/guests$/, auth: 'producer' },
  { up: 'ol', methods: ['GET', 'POST'], re: /^\/api\/v1\/productions\/[\w-]+\/guests\/invites$/, auth: 'producer' },
  { up: 'ol', methods: ['DELETE'], re: /^\/api\/v1\/productions\/[\w-]+\/guests\/invites\/[\w-]+$/, auth: 'producer' },
  { up: 'ol', methods: ['GET'], re: /^\/api\/v1\/(sources|graphics)$/, auth: 'producer' },
  // Open Intercom — commentator side, limited to the production in the token.
  // A commentator talks to one person by talking on that person's line.
  {
    up: 'ic', methods: ['GET'], re: /^\/api\/v1\/production\/(\d+)(\/line\/\d+)?$/, auth: 'commentator',
    allow: (c, m) => c.icp === m[1],
  },
  {
    up: 'ic', methods: ['POST'], re: /^\/api\/v1\/session$/, auth: 'commentator',
    allow: (c, _m, body) => String(body?.productionId) === c.icp,
  },
  { up: 'ic', methods: ['PATCH', 'DELETE'], re: /^\/api\/v1\/session\/[\w-]+$/, auth: 'commentator' },
  { up: 'ic', methods: ['GET'], re: /^\/api\/v1\/heartbeat\/[\w-]+$/, auth: 'commentator' },
  // Open Intercom — producer side
  { up: 'ic', methods: ['GET'], re: /^\/api\/v1\/productionlist$/, auth: 'producer' },
  { up: 'ic', methods: ['POST'], re: /^\/api\/v1\/production$/, auth: 'producer' },
  { up: 'ic', methods: ['POST'], re: /^\/api\/v1\/production\/\d+\/line$/, auth: 'producer' },
];

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) req.destroy(new Error('body too large'));
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  try {
    return JSON.parse((await readBody(req)).toString() || '{}');
  } catch {
    throw new StoreError(400, 'invalid JSON');
  }
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

const text = (res, status, value) => {
  res.writeHead(status, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
  res.end(value);
};

async function proxy(req, res, prefix, upstreamPath, search) {
  const up = UPSTREAMS[prefix];
  const base = up.base();
  if (!base) return json(res, 503, { error: `${prefix === 'ol' ? 'EOLPC_URL' : 'INTERCOM_URL'} is not configured` });

  let match;
  const rule = RULES.find((r) => r.up === prefix && r.methods.includes(req.method) && (match = upstreamPath.match(r.re)));
  if (!rule) return json(res, 403, { error: 'route not allowed by commentary proxy' });

  const body = ['GET', 'HEAD', 'DELETE'].includes(req.method) ? undefined : await readBody(req);

  if (rule.auth === 'producer' && !isProducer(req)) return json(res, 401, { error: 'producer sign-in or key required' });
  if (rule.auth === 'producer') logChange(req, `/${prefix}${upstreamPath}`);
  if (rule.auth === 'commentator' && !isProducer(req)) {
    const claims = commentatorClaims(req.headers['x-commentator-token']);
    if (!claims) return json(res, 401, { error: 'commentator link is invalid, has expired, or its production was deleted' });
    let parsed;
    try {
      parsed = body?.length ? JSON.parse(body.toString()) : undefined;
    } catch {
      return json(res, 400, { error: 'invalid JSON' });
    }
    if (rule.allow && !rule.allow(claims, match, parsed)) return json(res, 403, { error: 'not your intercom line' });
  }

  const send = async (forceToken) => {
    const headers = {};
    if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
    if (req.headers.accept) headers.accept = req.headers.accept;
    if (rule.auth === 'guest') {
      if (req.headers.authorization) headers.authorization = req.headers.authorization;
    } else {
      Object.assign(headers, await authHeaders(prefix, forceToken));
    }
    return fetch(`${base}${upstreamPath}${search}`, { method: req.method, headers, body });
  };

  let upstream;
  try {
    upstream = await send(false);
    if (upstream.status === 401 && rule.auth !== 'guest' && retriesOn401(prefix)) upstream = await send(true);
  } catch (err) {
    return json(res, 502, { error: `upstream unreachable: ${err.message}` });
  }

  const headers = { 'cache-control': 'no-store' };
  const ct = upstream.headers.get('content-type');
  if (ct) headers['content-type'] = ct;
  const location = upstream.headers.get('location');
  if (location) {
    // Keep WHIP/WHEP resource URLs on our origin so PATCH/DELETE come back through us.
    const abs = new URL(location, `${base}${upstreamPath}`);
    headers.location = abs.origin === new URL(base).origin ? `/${prefix}${abs.pathname}${abs.search}` : abs.href;
  }
  res.writeHead(upstream.status, headers);
  res.end(Buffer.from(await upstream.arrayBuffer()));
}

// ---------------------------------------------------------------------------
// Producer endpoints

/** Positions on air per production id, from the pages' reported state. */
function onAirByProduction() {
  const out = {};
  for (const [channel, s] of states) {
    if (!s?.onAir) continue;
    const [prd, pos] = channel.split('/');
    (out[prd] ??= []).push(pos);
  }
  return out;
}

/**
 * Commentator pages open per production id, those whose program is running,
 * and the LAN WebRTC addresses their Local commentary offers (per position).
 */
function desksByProduction() {
  const out = {};
  for (const [channel, s] of states) {
    const [prd, pos] = channel.split('/');
    const d = (out[prd] ??= { connected: [], running: [], webrtc: {} });
    d.connected.push(pos);
    if (s?.program === 'running') d.running.push(pos);
    if (typeof s?.webrtc === 'string' && s.webrtc) d.webrtc[pos] = s.webrtc.split(' ').filter((u) => /^http:\/\/[\w.:[\]-]+\/\?k=[\w-]+$/.test(u));
  }
  return out;
}

const NO_EOLPC = 'EOLPC is not set up on this server (EOLPC_URL). Choose Local SRT or WebRTC gateway.';
/** Productions whose program comes from EOLPC (the default kind). */
const usesEolpc = (p) => !['srt', 'webrtc'].includes(p?.transport);

async function producerRoute(req, res, url) {
  if (!isProducer(req)) return json(res, 401, { error: 'producer sign-in or key required' });
  const { pathname } = url;
  logChange(req, pathname);

  try {
    if (pathname === '/producer-api/info' && req.method === 'GET') {
      return json(res, 200, {
        bridgeToken: BRIDGE_TOKEN,
        store: productionStore.kind,
        retentionDays: RETENTION_DAYS,
        configured: { openLive: !!EOLPC_URL, intercom: !!INTERCOM_URL },
        user: producerOf(req),
      });
    }

    if (pathname === '/producer-api/productions') {
      if (req.method === 'GET') {
        const list = await productionStore.list();
        const ol = await eolpcStatus();
        return json(res, 200, {
          ...list,
          // Live state of each prepared production's EOLPC production.
          openLive: Object.fromEntries(
            list.items.filter((p) => p.prepared?.openLiveProductionId).map((p) => [p.id, ol[p.prepared.openLiveProductionId] ?? null]),
          ),
          store: productionStore.kind,
          retentionDays: RETENTION_DAYS,
          preparing: lifecycle.preparing,
          activating: lifecycle.activating,
          stopping: lifecycle.stopping,
          onAir: onAirByProduction(),
          desks: desksByProduction(),
        });
      }
      if (req.method === 'POST') {
        const body = await readJson(req);
        if (usesEolpc(body) && !EOLPC_URL) return json(res, 400, { error: NO_EOLPC });
        const saved = await productionStore.create(body);
        await lifecycle.refresh();
        if (lifecycle.isDue(saved)) background(lifecycle.prepare(saved.id));
        return json(res, 201, saved);
      }
    }

    const m = pathname.match(/^\/producer-api\/productions\/([\w-]+)(\/prepare|\/activate|\/stop)?$/);
    if (m?.[2] === '/prepare' && req.method === 'POST') {
      return json(res, 200, await lifecycle.prepare(m[1]));
    }
    if (m?.[2] === '/activate' && req.method === 'POST') {
      return json(res, 200, await lifecycle.activate(m[1]));
    }
    if (m?.[2] === '/stop' && req.method === 'POST') {
      return json(res, 200, await lifecycle.stop(m[1], `by ${producerOf(req)}`));
    }
    if (m && !m[2] && req.method === 'PUT') {
      const body = await readJson(req);
      if (usesEolpc(body) && !EOLPC_URL) return json(res, 400, { error: NO_EOLPC });
      await lifecycle.refresh();
      const current = lifecycle.find(m[1]);
      // The name matters only where a production was made (or found) by it.
      const byName = !current?.intercom?.productionId || (usesEolpc(current) && !current.openLive?.productionId);
      // A prepared production keeps its kind: an EOLPC production exists for it, or does not.
      if (current?.status === 'prepared' && (body.transport ?? 'openlive') !== current.transport) {
        return json(res, 409, { error: 'A prepared production cannot change where its program comes from. Duplicate it instead.' });
      }
      if (current?.status === 'prepared' && body.name !== current.name && byName) {
        return json(res, 409, { error: 'This production already exists in EOLPC and Open Intercom, so it cannot be renamed. Duplicate it instead.' });
      }
      // Another EOLPC production would leave the first one behind (and it may be on air): duplicate instead.
      const sameChoice = (a, b) => String(a?.productionId ?? '') === String(b?.productionId ?? '');
      if (current?.status === 'prepared' && !sameChoice(current.openLive, body.openLive)) {
        return json(res, 409, { error: 'This production is already set up, so its EOLPC production cannot be changed. Duplicate it instead.' });
      }
      // Another intercom production: what this one created or added in the old one is removed, and links made so far stop working.
      const switchIntercom = current?.status === 'prepared' && !sameChoice(current.intercom, body.intercom);
      if (switchIntercom && desksByProduction()[current.id]?.connected.length) {
        return json(res, 409, { error: 'Commentators are at the desk. Ask them to leave before switching the intercom production.' });
      }
      const saved = await productionStore.update(m[1], body);
      await lifecycle.refresh();
      if (switchIntercom) {
        await lifecycle
          .releaseIntercom(saved.id, { name: current.name, keep: body.intercom?.productionId ?? null })
          .catch((err) => console.log(`[production] [${saved.name}] leaving the old intercom production failed: ${err.message}`));
      }
      // Re-run the setup of a prepared production so added content and positions appear.
      if (saved.status !== 'draft' || lifecycle.isDue(saved)) background(lifecycle.prepare(saved.id));
      return json(res, 200, saved);
    }
    if (m && !m[2] && req.method === 'DELETE') {
      await lifecycle.remove(m[1]);
      return json(res, 200, { ok: true });
    }

    if (pathname === '/producer-api/commentator-token' && req.method === 'POST') {
      const body = await readJson(req);
      const pos = String(body.position ?? '').replace(/[^\w-]/g, '');
      if (!pos) return json(res, 400, { error: 'position required' });
      const prd = body.productionId ? String(body.productionId) : undefined;
      if (prd && !lifecycle.find(prd)) return json(res, 404, { error: 'production not found' });
      const seconds = Math.min(MAX_LINK_SECONDS, Math.max(60, Number(body.expiresInS) || 6 * 3600));
      const exp = Math.floor(Date.now() / 1000) + seconds;
      const claims = {
        pos,
        exp,
        ...(prd ? { prd } : {}),
        ...(body.icp && body.icl ? { icp: String(body.icp), icl: String(body.icl) } : {}),
      };
      return json(res, 200, {
        token: issueCommentatorToken(signingKey, claims),
        companionToken: issueCompanionToken(signingKey, { pos, prd, exp }),
        exp,
      });
    }
  } catch (err) {
    if (err instanceof StoreError) return json(res, err.status, { error: err.message });
    throw err;
  }
  return json(res, 404, { error: 'not found' });
}

/**
 * The desk page asks for its own Companion token, to show the Stream Deck URLs,
 * and, in a local SRT production, for the SRT settings of its position (handed
 * to Local commentary on the commentator's computer), or in a WebRTC gateway
 * production for its position's WHIP/WHEP addresses and tokens.
 */
function commentatorRoute(req, res, pathname) {
  const claims = commentatorClaims(req.headers['x-commentator-token']);
  if (!claims) return json(res, 401, { error: 'commentator link is invalid, has expired, or its production was deleted' });
  if (pathname === '/commentator-api/companion' && req.method === 'GET') {
    return json(res, 200, {
      position: claims.pos,
      token: issueCompanionToken(signingKey, { pos: claims.pos, prd: claims.prd, exp: claims.exp }),
      exp: claims.exp,
    });
  }
  if (pathname === '/commentator-api/srt' && req.method === 'GET') {
    const p = claims.prd && lifecycle.find(claims.prd);
    if (!p || p.transport !== 'srt' || !p.srt) return json(res, 404, { error: 'this link is not for a local SRT production' });
    if (p.stoppedAt) return json(res, 409, { error: `The producer has stopped "${p.name}". Ask them to start it again.` });
    const index = p.prepared?.positions.findIndex((x) => x.label === claims.pos) ?? -1;
    const output = p.srt.outputs[index];
    if (!output) return json(res, 404, { error: `no outgoing SRT for position ${claims.pos}` });
    return json(res, 200, { production: p.name, input: p.srt.input, pgm: p.srt.pgm ?? null, output, preview: p.srt.preview, video: p.srt.video, lanWebrtc: p.srt.lanWebrtc === true });
  }
  if (pathname === '/commentator-api/webrtc' && req.method === 'GET') {
    const p = claims.prd && lifecycle.find(claims.prd);
    if (!p || p.transport !== 'webrtc' || !p.webrtc) return json(res, 404, { error: 'this link is not for a WebRTC gateway production' });
    if (p.stoppedAt) return json(res, 409, { error: `The producer has stopped "${p.name}". Ask them to start it again.` });
    const index = p.prepared?.positions.findIndex((x) => x.label === claims.pos) ?? -1;
    const output = p.webrtc.outputs[index];
    if (!output) return json(res, 404, { error: `no commentary WHIP address for position ${claims.pos}` });
    const { input, pgm, video, decoderDelay, turn } = p.webrtc;
    return json(res, 200, {
      production: p.name,
      input,
      pgm: pgm ?? null,
      output,
      video,
      decoderDelay,
      iceServers: turn ? [{ urls: turn.urls, ...(turn.username ? { username: turn.username, credential: turn.credential } : {}) }] : [],
    });
  }
  return json(res, 404, { error: 'not found' });
}

// ---------------------------------------------------------------------------
// Companion bridge: Companion's "Generic: HTTP Requests" module calls
// /api/<position>/<command>?token=<Companion token>; the pages of that position
// get it over WS. The bridge token also works, with &production=<name or id>.

// INTERCOM and COUGH are momentary only (press / release); their old toggles are gone.
const COMMANDS = new Set([
  'mode/talk', 'mode/off', 'talk/toggle',
  'talkback/down', 'talkback/up',
  'cough/down', 'cough/up',
]);
const LINE_COMMAND = /^line\/\d+\/(toggle|down|up|talk|listen)$/;
/** @type {Map<string, Set<import('ws').WebSocket>>} pages per channel */
const channels = new Map();
/** @type {Map<string, Record<string, unknown>>} last reported state per channel */
const states = new Map();
/** @type {Map<string, {levels?: object, info?: object}>} last reported levels and devices per channel (the producer's Control) */
const desksInfo = new Map();
/** @type {Map<string, Set<import('ws').WebSocket>>} producers' Control views per production id */
const watchers = new Map();

/** Sends a message to the producers watching a production's Control. */
function sendToWatchers(prd, message) {
  const msg = JSON.stringify(message);
  watchers.get(prd)?.forEach((ws) => ws.readyState === ws.OPEN && ws.send(msg));
}

/** Sends a message to every commentator page of one production. */
function sendToProduction(id, message) {
  const msg = JSON.stringify(message);
  for (const [channel, pages] of channels) {
    if (!channel.startsWith(`${id}/`)) continue;
    pages.forEach((ws) => ws.readyState === ws.OPEN && ws.send(msg));
  }
}

/** Resolves the channel a Companion request may reach, or null. */
function bridgeChannel(req, url, position) {
  const token = url.searchParams.get('token') ?? req.headers['x-bridge-token'];
  if (safeEqual(token, BRIDGE_TOKEN)) {
    const production = url.searchParams.get('production');
    return channelOf(production ? (lifecycle.find(production)?.id ?? production) : undefined, position);
  }
  const claims = companionClaims(token);
  return claims && claims.pos === position ? channelOf(claims.prd, position) : null;
}

function bridge(req, res, url, position, rest) {
  const channel = bridgeChannel(req, url, position);
  if (!channel) return json(res, 401, { error: 'Companion token missing, expired, or for another position' });
  if (rest === 'state') return json(res, 200, states.get(channel) ?? {});
  if (rest.startsWith('state/')) {
    const value = (states.get(channel) ?? {})[rest.slice('state/'.length)];
    return text(res, 200, value === undefined ? '' : String(value));
  }
  if (!COMMANDS.has(rest) && !LINE_COMMAND.test(rest)) return json(res, 404, { error: `unknown command ${rest}` });
  const targets = channels.get(channel) ?? new Set();
  const msg = JSON.stringify({ type: 'command', command: rest });
  targets.forEach((ws) => ws.readyState === ws.OPEN && ws.send(msg));
  json(res, 200, { ok: true, position, command: rest, delivered: targets.size });
}

// ---------------------------------------------------------------------------
// /clock: Finnish time (the server's NTP-corrected clock), for reading a picture's
// delay off a screen on another computer whose clock is not in sync (it syncs like NTP over /time).

const CLOCK_PAGE = `<!doctype html><meta charset="utf-8"><title>Clock</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{margin:0;background:#111;color:#eee;font:700 14vw/1 ui-monospace,Consolas,monospace;display:grid;place-items:center;height:100vh}
small{display:block;font:400 2vw system-ui;color:#888;text-align:center;margin-top:2vw}</style>
<div><div id="t">--:--:--.---</div><small id="s">syncing…</small></div>
<script>
let offset = 0;
async function sync() {
  let best = null;
  for (let i = 0; i < 10; i++) {
    const t0 = performance.timeOrigin + performance.now();
    const { now, synced, source } = await (await fetch('/time', { cache: 'no-store' })).json();
    const t1 = performance.timeOrigin + performance.now();
    if (!best || t1 - t0 < best.rtt) best = { rtt: t1 - t0, offset: now - (t0 + t1) / 2, synced, source };
  }
  offset = best.offset;
  document.getElementById('s').textContent = (best.synced ? 'Finnish time (' + best.source + ')' : 'The commentary server’s clock (no NTP)') + ': this computer is ' + (offset / 1000).toFixed(3) + ' s behind; round trip ' + best.rtt.toFixed(0) + ' ms';
}
const pad = (n, w = 2) => String(n).padStart(w, '0');
function tick() {
  const d = new Date(Date.now() + offset);
  document.getElementById('t').textContent = pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + '.' + pad(d.getMilliseconds(), 3);
  requestAnimationFrame(tick);
}
sync();
setInterval(sync, 60000);
tick();
</script>`;

// ---------------------------------------------------------------------------
// Static files (SPA)

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
};

async function serveStatic(res, pathname) {
  const rel = path.normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
  let file = path.join(STATIC_DIR, rel);
  if (!file.startsWith(STATIC_DIR)) return json(res, 400, { error: 'bad path' });
  try {
    if (!(await fs.stat(file)).isFile()) throw new Error('not a file');
  } catch {
    file = path.join(STATIC_DIR, 'index.html');
  }
  try {
    const data = await fs.readFile(file);
    const immutable = file.includes(`${path.sep}assets${path.sep}`);
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'referrer-policy': 'no-referrer',
    });
    res.end(data);
  } catch {
    json(res, 404, { error: 'run "npm run build" first' });
  }
}

// ---------------------------------------------------------------------------

const downloads = createDownloads({ root: ROOT, env });
// Finnish time for /time (the Time picture, /clock, test-source.mjs --clock). NTP_SERVERS=off: this computer's clock.
const ntpServers = (env.NTP_SERVERS ?? DEFAULT_NTP_SERVERS.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
const clock = createNtpClock({ servers: ntpServers[0] === 'off' ? [] : ntpServers, port: Number(env.NTP_PORT || 123), log: (m) => console.log(m) });
if (ntpServers[0] !== 'off') clock.start();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  try {
    if (url.pathname === '/healthz') return json(res, 200, { ok: true });
    // Finnish time (NTP), for pages and computers whose clock is not in sync: the Time picture, /clock, test-source.mjs --clock.
    if (url.pathname === '/time') return json(res, 200, clock.status());
    if (url.pathname === '/clock' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(CLOCK_PAGE);
    }
    if (url.pathname === '/config') return json(res, 200, { openLive: !!EOLPC_URL, intercom: !!INTERCOM_URL });
    if (url.pathname.startsWith('/auth/')) return await login.route(req, res, url);
    if (url.pathname.startsWith('/producer-api/')) return await producerRoute(req, res, url);
    if (url.pathname.startsWith('/commentator-api/')) return commentatorRoute(req, res, url.pathname);
    if (url.pathname.startsWith('/download/local-commentary')) return downloads.route(req, res, url.pathname);
    const p = url.pathname.match(/^\/(ol|ic)(\/api\/v1\/.*)$/);
    if (p) return await proxy(req, res, p[1], p[2], url.search);
    const b = url.pathname.match(/^\/api\/([\w-]+)\/(.+)$/);
    if (b) return bridge(req, res, url, b[1], b[2]);
    if (req.method === 'GET' || req.method === 'HEAD') return await serveStatic(res, url.pathname);
    json(res, 404, { error: 'not found' });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) json(res, 500, { error: String(err.message ?? err) });
  }
});

// Page side of the bridge: a commentator page joins its own channel with its
// commentator token; tools may join any with the bridge token.
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/control') return upgradeControl(req, socket, head, url);
  if (url.pathname !== '/ws') return socket.destroy();
  const claims = commentatorClaims(url.searchParams.get('ct'));
  const position = url.searchParams.get('position') || 'default';
  let channel = null;
  if (claims && claims.pos === position) channel = channelOf(claims.prd, position);
  else if (safeEqual(url.searchParams.get('token'), BRIDGE_TOKEN)) {
    const production = url.searchParams.get('production');
    channel = channelOf(production ? (lifecycle.find(production)?.id ?? production) : undefined, position);
  }
  if (!channel) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    if (!channels.has(channel)) channels.set(channel, new Set());
    channels.get(channel).add(ws);
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
    const [prd, position] = channel.split('/');
    // A producer is already watching this production's Control: the page sends its meters at once.
    if (watchers.get(prd)?.size) ws.send(JSON.stringify({ type: 'watch', on: true }));
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg.type === 'state') {
          states.set(channel, msg.state);
          sendToWatchers(prd, { type: 'state', position, state: msg.state });
        } else if (msg.type === 'levels' || msg.type === 'info') {
          const d = desksInfo.get(channel) ?? {};
          d[msg.type] = msg[msg.type];
          desksInfo.set(channel, d);
          sendToWatchers(prd, { type: msg.type, position, [msg.type]: msg[msg.type] });
        } else if (msg.type === 'meters') {
          sendToWatchers(prd, { type: 'meters', position, meters: msg.meters });
        } else if (msg.type === 'health') {
          // Connection health (src/health.ts), every 2 s while watched; passed on as it is.
          sendToWatchers(prd, { type: 'health', position, health: msg.health });
        }
      } catch { /* ignore */ }
    });
    ws.on('close', () => {
      const open = channels.get(channel);
      open?.delete(ws);
      // A position nobody is connected to is not on air.
      if (!open?.size) {
        states.delete(channel);
        desksInfo.delete(channel);
        sendToWatchers(prd, { type: 'gone', position });
      }
    });
  });
});

// The producer's Control (docs/CONTROL-DESIGN.md): /control?production=<id>, with the
// producer's sign-in cookie or &key=<producer key>, from this server's own pages only.
// It gets a snapshot of the production's commentators, then their changes and meters,
// and may set levels, take a commentator off air, or hold their cough.
const controlWss = new WebSocketServer({ noServer: true });
function upgradeControl(req, socket, head, url) {
  const who = safeEqual(url.searchParams.get('key'), PRODUCER_KEY) ? 'producer key' : login.user(req);
  const preset = lifecycle.find(url.searchParams.get('production') ?? '');
  if (!who || !sameOrigin(req) || !preset) return socket.destroy();
  const prd = preset.id;
  controlWss.handleUpgrade(req, socket, head, (ws) => {
    if (!watchers.has(prd)) watchers.set(prd, new Set());
    const set = watchers.get(prd);
    set.add(ws);
    if (set.size === 1) sendToProduction(prd, { type: 'watch', on: true });
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
    const desks = {};
    for (const [channel, s] of states) {
      const [p, position] = channel.split('/');
      if (p === prd) desks[position] = { state: s, ...desksInfo.get(channel) };
    }
    ws.send(JSON.stringify({ type: 'snapshot', production: prd, desks }));
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(String(data));
        const pages = channels.get(channelOf(prd, String(msg.position ?? '')));
        if (!pages?.size) return;
        let out = null;
        if (msg.type === 'set') {
          const patch = cleanPatch(msg.patch);
          if (patch) out = { type: 'set', patch, by: 'producer' };
        } else if (msg.type === 'command' && CONTROL_COMMANDS.has(msg.command)) {
          out = { type: 'command', command: msg.command, by: 'producer' };
        }
        if (!out) return;
        console.log(`[producer] ${who}: control ${preset.name}/${msg.position} ${out.type === 'set' ? JSON.stringify(out.patch) : out.command}`);
        const text = JSON.stringify(out);
        pages.forEach((page) => page.readyState === page.OPEN && page.send(text));
      } catch { /* ignore */ }
    });
    ws.on('close', () => {
      set.delete(ws);
      if (!set.size) {
        watchers.delete(prd);
        sendToProduction(prd, { type: 'watch', on: false });
      }
    });
  });
}

// The OSC ingress closes connections idle for 60 s; ping well inside that.
setInterval(() => {
  for (const ws of [...wss.clients, ...controlWss.clients]) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 25_000).unref();

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use — is the commentary app already running? Stop it, or set PORT to another value.`);
    process.exit(1);
  }
  throw err;
});

// Load the list before taking requests, so links of existing productions are recognised.
await lifecycle.refresh().catch((err) => console.warn(`[production] ${err.message}`));

server.listen(PORT, () => {
  console.log(`Commentary server on port ${PORT}`);
  console.log(`  EOLPC:  ${EOLPC_URL || '(not set)'}`);
  console.log(`  Intercom:   ${INTERCOM_URL || '(not set)'}`);
  console.log(`  OSC token:  ${OSC_PAT ? 'set' : 'not set (no SAT injection)'}`);
  console.log(`  Upstream auth: EOLPC ${describeUpstreamAuth(UPSTREAM_AUTH.ol, OSC_PAT)}, intercom ${describeUpstreamAuth(UPSTREAM_AUTH.ic, OSC_PAT)}`);
  console.log(`  Productions: ${productionStore.kind === 'couchdb' ? `CouchDB ${env.PRODUCTIONS_DB_URL}` : 'productions.json (no PRODUCTIONS_DB_URL)'}, ${lifecycle.presets.length} prepared or planned, deleted ${RETENTION_DAYS} days after broadcast`);
  if (instanceSecret.source === 'ephemeral') {
    console.warn('  WARNING: could not store .instance-secret; keys and links change on every restart. Set INSTANCE_SECRET.');
  }
  if (login.enabled) {
    console.log(`  Producer sign-in: ${login.describe()}`);
    console.log(`  Producer page: ${APP_URL}/producer (redirect URI to register: ${APP_URL}/auth/callback)`);
    if (login.nobodyAllowed) console.warn('  WARNING: PRODUCER_EMAILS is empty, so nobody can sign in. Set e.g. PRODUCER_EMAILS=@example.com');
    if (!env.PRODUCER_KEY) console.log(`  Emergency producer link (keep private): ${APP_URL}/producer#key=${PRODUCER_KEY}`);
  } else if (!env.PRODUCER_KEY) {
    console.log(`  Producer page: ${APP_URL}/producer#key=${PRODUCER_KEY}`);
  }
  console.log(`  Local commentary downloads: ${downloads.mode}`);
  downloads.start();
  // Every production has an intercom; EOLPC is only needed for EOLPC productions.
  if (INTERCOM_URL) {
    background(lifecycle.tick());
    setInterval(() => background(lifecycle.tick()), TICK_MS);
  }
});
