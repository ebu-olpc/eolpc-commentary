// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Instance secrets and commentator tokens.
 *
 * Everything derives from one instance secret: INSTANCE_SECRET, else a random
 * value generated on first start and kept in .instance-secret (gitignored).
 * PRODUCER_KEY / BRIDGE_TOKEN env vars override the derived values. Producer
 * sign-in cookies (login.mjs) are signed with their own derived key.
 *
 * A commentator token is the app's own share link credential:
 *   base64url(JSON claims) "." base64url(HMAC-SHA256(claims))
 * claims = { pos, prd, icp, icl, exp }  (prd = production preset id, exp in seconds since epoch)
 *
 * A Companion token has the same form with k: "cmp" and only { k, pos, prd, exp }:
 * it controls one position of one production and cannot be used as a link.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function loadInstanceSecret(root, env) {
  if (env.INSTANCE_SECRET) return { secret: env.INSTANCE_SECRET, source: 'env' };
  const file = path.join(root, '.instance-secret');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing) return { secret: existing, source: 'file' };
  } catch {
    /* first start */
  }
  const secret = crypto.randomBytes(32).toString('base64url');
  try {
    fs.writeFileSync(file, secret, { mode: 0o600 });
    return { secret, source: 'generated' };
  } catch {
    return { secret, source: 'ephemeral' };
  }
}

const derive = (secret, purpose, length = 24) =>
  crypto.createHmac('sha256', secret).update(purpose).digest('base64url').slice(0, length);

export function deriveKeys(secret, env) {
  return {
    producerKey: env.PRODUCER_KEY || derive(secret, 'producer-key'),
    bridgeToken: env.BRIDGE_TOKEN || derive(secret, 'bridge-token'),
    signingKey: derive(secret, 'commentator-token', 43),
    loginKey: derive(secret, 'producer-login', 43),
  };
}

const sign = (key, data) => crypto.createHmac('sha256', key).update(data).digest('base64url');

export function issueCommentatorToken(key, claims) {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${body}.${sign(key, body)}`;
}

/** Returns the claims, or null when the token is malformed, forged, expired or a Companion token. */
export function verifyCommentatorToken(key, token) {
  const claims = verifySigned(key, token);
  return claims && claims.k === undefined ? claims : null;
}

export function issueCompanionToken(key, { pos, prd, exp }) {
  return issueCommentatorToken(key, { k: 'cmp', pos, ...(prd ? { prd } : {}), exp });
}

export function verifyCompanionToken(key, token) {
  const claims = verifySigned(key, token);
  return claims?.k === 'cmp' ? claims : null;
}

function verifySigned(key, token) {
  if (typeof token !== 'string') return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const expected = Buffer.from(sign(key, body));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  try {
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
    return typeof claims.exp === 'number' && claims.exp * 1000 > Date.now() ? claims : null;
  } catch {
    return null;
  }
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
