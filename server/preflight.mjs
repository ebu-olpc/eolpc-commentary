#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Connectivity check for the configured EOLPC and Open Intercom instances.
 * Reads the same env as the server (use: node --env-file=.env server/preflight.mjs).
 * Exits non-zero when something the server needs is missing or unreachable.
 */
import { loadSecrets } from './secrets.mjs';
import { allUpstreamAuth, describeUpstreamAuth } from './upstream-auth.mjs';

try {
  const loaded = loadSecrets(process.env);
  for (const name of loaded) console.log(`  ok    ${name} fetched from the secret manager`);
} catch (err) {
  console.log(`  FAIL  ${err.message}`);
  process.exit(1);
}
const env = process.env;
// OPEN_LIVE_URL is the setting's earlier name, still read.
const EOLPC_URL = (env.EOLPC_URL ?? env.OPEN_LIVE_URL ?? '').replace(/\/+$/, '');
const INTERCOM_URL = (env.INTERCOM_URL ?? '').replace(/\/+$/, '');
const OSC_PAT = env.OSC_PAT || env.OSC_ACCESS_TOKEN || '';
const OSC_TOKEN_URL = env.OSC_TOKEN_URL ?? 'https://token.svc.prod.osaas.io/servicetoken';

let failed = false;
const ok = (msg) => console.log(`  ok    ${msg}`);
const bad = (msg) => {
  failed = true;
  console.log(`  FAIL  ${msg}`);
};

let UPSTREAM_AUTH = { ol: {}, ic: {} };
try {
  UPSTREAM_AUTH = allUpstreamAuth(env);
} catch (err) {
  bad(err.message);
}
const FIXED = { 'eyevinn-open-live': UPSTREAM_AUTH.ol, 'eyevinn-intercom-manager': UPSTREAM_AUTH.ic };
for (const [label, up] of [['EOLPC', 'ol'], ['Open Intercom', 'ic']]) {
  if (Object.keys(UPSTREAM_AUTH[up]).length) ok(`${label}: authenticates with ${describeUpstreamAuth(UPSTREAM_AUTH[up], '')} (no OSC token)`);
}

async function sat(serviceId) {
  if (!OSC_PAT) return '';
  const res = await fetch(OSC_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-pat-jwt': `Bearer ${OSC_PAT}` },
    body: JSON.stringify({ serviceId }),
  });
  if (!res.ok) throw new Error(`OSC refused a token for ${serviceId} (HTTP ${res.status}). Is OSC_PAT valid and the service in your subscriptions?`);
  return (await res.json()).token;
}

async function probe(label, base, serviceId, path, describe) {
  if (!base) return bad(`${label}: URL not set`);
  try {
    const fixed = FIXED[serviceId];
    const usesFixed = Object.keys(fixed).length > 0;
    const token = usesFixed ? '' : await sat(serviceId);
    const res = await fetch(`${base}${path}`, {
      headers: usesFixed ? fixed : token ? { authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 || res.status === 403) {
      const why = usesFixed
        ? 'API key / auth header not accepted by this instance'
        : OSC_PAT
          ? 'token not accepted by this instance'
          : 'instance needs an OSC token (OSC_PAT), or an API key for a self-hosted instance';
      return bad(`${label}: HTTP ${res.status} — ${why}`);
    }
    if (!res.ok) return bad(`${label}: HTTP ${res.status} from ${base}${path}`);
    ok(`${label}: ${describe(await res.json())}`);
  } catch (err) {
    bad(`${label}: ${err.cause?.code ?? err.message}`);
  }
}

if (OSC_PAT) {
  try {
    const payload = JSON.parse(Buffer.from(OSC_PAT.split('.')[1], 'base64url').toString());
    const days = payload.exp ? Math.floor((payload.exp * 1000 - Date.now()) / 86_400_000) : null;
    if (days !== null && days < 0) bad('OSC_PAT has expired — create a new one at app.osaas.io');
    else ok(`OSC_PAT for tenant "${payload.tenantId ?? '?'}"${days !== null ? `, valid ${days} more days` : ''}`);
  } catch {
    ok('OSC_PAT set');
  }
} else {
  console.log('  note  OSC_PAT not set — only instances without the OSC gate will work');
}

if (EOLPC_URL) {
  await probe('EOLPC', EOLPC_URL, 'eyevinn-open-live', '/api/v1/productions', (b) => {
    const list = Array.isArray(b) ? b : (b.productions ?? []);
    return `${list.length} production(s), ${list.filter((p) => p.status === 'active').length} active`;
  });
} else {
  console.log('  note  EOLPC_URL not set — only Local SRT productions (vMix, OB van, encoder) can be made');
}
await probe('Open Intercom', INTERCOM_URL, 'eyevinn-intercom-manager', '/api/v1/productionlist?limit=1&offset=0', (b) =>
  `${b.totalItems ?? (b.productions ?? []).length} production(s)`,
);

const DB_URL = (env.PRODUCTIONS_DB_URL ?? '').replace(/\/+$/, '');
if (DB_URL) {
  try {
    const auth = env.PRODUCTIONS_DB_USER
      ? { authorization: `Basic ${Buffer.from(`${env.PRODUCTIONS_DB_USER}:${env.PRODUCTIONS_DB_PASSWORD ?? ''}`).toString('base64')}` }
      : {};
    const res = await fetch(`${DB_URL}/_session`, { headers: auth, signal: AbortSignal.timeout(15_000) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 401) bad(`Production database: HTTP ${res.status} from ${DB_URL}`);
    else if (!body.userCtx?.name) bad('Production database: login refused (PRODUCTIONS_DB_USER / PRODUCTIONS_DB_PASSWORD)');
    else ok(`Production database: logged in as "${body.userCtx.name}"`);
  } catch (err) {
    bad(`Production database: ${err.cause?.code ?? err.message}`);
  }
} else {
  console.log('  note  PRODUCTIONS_DB_URL not set — productions are kept in productions.json on this computer');
}

const OIDC_ISSUER = (env.OIDC_ISSUER ?? '').replace(/\/+$/, '');
if (OIDC_ISSUER) {
  try {
    const res = await fetch(`${OIDC_ISSUER}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) bad(`Producer sign-in: HTTP ${res.status} from ${OIDC_ISSUER}/.well-known/openid-configuration`);
    else if (!env.OIDC_CLIENT_ID || !env.OIDC_CLIENT_SECRET) bad('Producer sign-in: OIDC_CLIENT_ID and OIDC_CLIENT_SECRET are needed');
    else if (!(env.PRODUCER_EMAILS ?? '').trim()) bad('Producer sign-in: PRODUCER_EMAILS is empty, so nobody could sign in');
    else ok(`Producer sign-in: ${OIDC_ISSUER}, allowed ${env.PRODUCER_EMAILS}`);
  } catch (err) {
    bad(`Producer sign-in: ${err.cause?.code ?? err.message}`);
  }
} else {
  console.log('  note  OIDC_ISSUER not set — the producer page uses the producer key only');
}

if (EOLPC_URL.includes('open-live-studio')) {
  bad('EOLPC_URL points at EOLPC Studio; use the backend (eyevinn-open-live) URL from Studio\'s /env-config.js');
}

process.exit(failed ? 1 : 0);
