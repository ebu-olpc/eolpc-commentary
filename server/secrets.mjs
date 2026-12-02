// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Secrets from a secret manager, so they need not be written into .env.
 *
 * For each secret setting X below, X_FROM may say where to fetch it at start:
 *   scw:<secret-id>[@<region>]   Scaleway Secret Manager, through the scw CLI and its
 *                                own login (scw init); the latest enabled version
 *   file:<path>                  the file's contents (Docker/Kubernetes secrets,
 *                                systemd credentials, any manager that mounts files)
 *   cmd:<command>                a shell command whose output is the value, for any
 *                                other manager (e.g. cmd:op read op://vault/item/field,
 *                                cmd:vault kv get -field=password secret/commentary)
 * X_FROM wins over a value typed straight into X. One trailing newline is removed.
 */
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';

export const SECRET_SETTINGS = [
  'OSC_PAT',
  'PRODUCTIONS_DB_PASSWORD',
  'OIDC_CLIENT_SECRET',
  'INSTANCE_SECRET',
  'PRODUCER_KEY',
  'BRIDGE_TOKEN',
  // Self-hosted EOLPC / Open Intercom (upstream-auth.mjs)
  'EOLPC_API_KEY',
  'INTERCOM_API_KEY',
  'EOLPC_AUTH_HEADER',
  'INTERCOM_AUTH_HEADER',
];

const TIMEOUT_MS = 30_000;
const stripNewline = (s) => s.replace(/\r?\n$/, '');

/** The value a reference points at. Throws with a readable message (never the value). */
export function fetchSecret(ref, { run = execFileSync, shell = execSync, readFile = fs.readFileSync } = {}) {
  const colon = ref.indexOf(':');
  const kind = colon > 0 ? ref.slice(0, colon) : '';
  const rest = ref.slice(colon + 1).trim();
  if (!rest) throw new Error(`"${ref}" names no secret`);
  const opts = { encoding: 'utf8', timeout: TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] };
  switch (kind) {
    case 'scw': {
      const [id, region] = rest.split('@');
      const args = ['secret', 'version', 'access', id, 'revision=latest_enabled', 'raw=true'];
      if (region) args.push(`region=${region}`);
      return stripNewline(run('scw', args, opts));
    }
    case 'file':
      return stripNewline(readFile(rest, 'utf8'));
    case 'cmd':
      return stripNewline(shell(rest, opts));
    default:
      throw new Error(`"${ref}" should start with scw:, file: or cmd:`);
  }
}

/**
 * Fills each X from X_FROM. Returns the names it loaded; throws on the first
 * failure, naming the setting, so a server never starts with a missing secret.
 */
export function loadSecrets(env = process.env, deps) {
  const loaded = [];
  for (const name of SECRET_SETTINGS) {
    const ref = (env[`${name}_FROM`] ?? '').trim();
    if (!ref) continue;
    let value;
    try {
      value = fetchSecret(ref, deps);
    } catch (err) {
      const detail = (err.stderr ? String(err.stderr) : err.message).trim().split('\n')[0];
      throw new Error(`${name}_FROM: could not fetch ${ref.split(':')[0]}: secret (${detail})`);
    }
    if (!value) throw new Error(`${name}_FROM: the secret ${ref} is empty`);
    env[name] = value;
    loaded.push(name);
  }
  return loaded;
}
