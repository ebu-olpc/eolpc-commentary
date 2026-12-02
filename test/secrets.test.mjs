// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/** Secrets fetched from a secret manager (X_FROM), without the value ever going into .env. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test, expect } from 'vitest';
import { fetchSecret, loadSecrets } from '../server/secrets.mjs';

describe('fetchSecret', () => {
  test('scw: asks the scw CLI for the latest enabled version, with the region', () => {
    const calls = [];
    const run = (cmd, args) => (calls.push([cmd, ...args]), 's3cret\n');
    expect(fetchSecret('scw:1111-2222@nl-ams', { run })).toBe('s3cret');
    expect(calls[0]).toEqual(['scw', 'secret', 'version', 'access', '1111-2222', 'revision=latest_enabled', 'raw=true', 'region=nl-ams']);
    fetchSecret('scw:1111-2222', { run });
    expect(calls[1].some((a) => a.startsWith('region='))).toBe(false);
  });

  test('file: reads the file and drops one trailing newline', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'secrets-')), 'pw');
    fs.writeFileSync(file, 'line one\n\n');
    expect(fetchSecret(`file:${file}`)).toBe('line one\n');
  });

  test('cmd: runs the command and uses what it prints', () => {
    expect(fetchSecret('cmd:node -e "process.stdout.write(\'from-cmd\')"')).toBe('from-cmd');
  });

  test.each(['vault:x', 'plain', 'scw:', 'file:  '])('refuses %j', (ref) => {
    expect(() => fetchSecret(ref)).toThrow();
  });
});

describe('loadSecrets', () => {
  test('fills X from X_FROM, overriding a value typed into X, and leaves other settings alone', () => {
    const env = { OSC_PAT: 'typed', OSC_PAT_FROM: 'cmd:fake', PRODUCTIONS_DB_PASSWORD: 'kept', EOLPC_URL_FROM: 'cmd:ignored' };
    const loaded = loadSecrets(env, { shell: (c) => `value-of-${c}\n` });
    expect(loaded).toEqual(['OSC_PAT']);
    expect(env.OSC_PAT).toBe('value-of-fake');
    expect(env.PRODUCTIONS_DB_PASSWORD).toBe('kept');
    expect(env.EOLPC_URL).toBeUndefined();
  });

  test('a failure names the setting but never prints a value', () => {
    const env = { OIDC_CLIENT_SECRET_FROM: 'scw:abc' };
    const run = () => {
      throw Object.assign(new Error('x'), { stderr: 'permission denied\nmore' });
    };
    expect(() => loadSecrets(env, { run })).toThrow('OIDC_CLIENT_SECRET_FROM: could not fetch scw: secret (permission denied)');
  });

  test('an empty secret is an error, not a silent empty password', () => {
    expect(() => loadSecrets({ PRODUCTIONS_DB_PASSWORD_FROM: 'cmd:x' }, { shell: () => '\n' })).toThrow(/is empty/);
  });
});
