// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Fixed credentials for self-hosted EOLPC / Open Intercom (not on OSC).
 *
 *   EOLPC_API_KEY, INTERCOM_API_KEY          sent as "Authorization: Bearer <key>"
 *   EOLPC_AUTH_HEADER, INTERCOM_AUTH_HEADER  "Name: value", one extra request header,
 *                                            for a gateway that admits callers by a
 *                                            shared-secret header
 *
 * When either is set for an upstream, it is sent instead of an OSC Service Access
 * Token, and no token is fetched for that upstream. Unset, OSC behaviour is unchanged.
 * All four take <NAME>_FROM like the other secrets (secrets.mjs).
 */

export const UPSTREAM_PREFIX = { ol: 'EOLPC', ic: 'INTERCOM' };

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const RESERVED = new Set(['host', 'content-type', 'content-length', 'accept', 'connection', 'transfer-encoding']);

/**
 * The fixed auth headers for one upstream ('ol' or 'ic'), or {} when none are set.
 * Throws with a readable message (never the value) when *_AUTH_HEADER is malformed.
 */
export function upstreamAuthHeaders(env, up) {
  const prefix = UPSTREAM_PREFIX[up];
  if (!prefix) throw new Error(`unknown upstream ${up}`);
  const headers = {};
  const key = (env[`${prefix}_API_KEY`] ?? '').trim();
  if (key) headers.authorization = `Bearer ${key}`;
  const raw = (env[`${prefix}_AUTH_HEADER`] ?? '').trim();
  if (raw) {
    const colon = raw.indexOf(':');
    const name = colon > 0 ? raw.slice(0, colon).trim().toLowerCase() : '';
    const value = colon > 0 ? raw.slice(colon + 1).trim() : '';
    if (!name || !HEADER_NAME.test(name) || !value || /[\r\n]/.test(value)) {
      throw new Error(`${prefix}_AUTH_HEADER must look like "Header-Name: value"`);
    }
    if (RESERVED.has(name)) throw new Error(`${prefix}_AUTH_HEADER cannot set ${name}`);
    if (name === 'authorization' && key) throw new Error(`set either ${prefix}_API_KEY or an Authorization ${prefix}_AUTH_HEADER, not both`);
    headers[name] = value;
  }
  return headers;
}

/** Fixed auth headers for both upstreams; throws on a malformed setting. */
export const allUpstreamAuth = (env) => ({ ol: upstreamAuthHeaders(env, 'ol'), ic: upstreamAuthHeaders(env, 'ic') });

/** For the start log: what authenticates calls to one upstream (no values). */
export function describeUpstreamAuth(headers, oscPat) {
  const names = Object.keys(headers);
  if (names.length) return names.map((n) => (n === 'authorization' ? 'API key' : `${n} header`)).join(' + ');
  return oscPat ? 'OSC token' : 'none';
}
