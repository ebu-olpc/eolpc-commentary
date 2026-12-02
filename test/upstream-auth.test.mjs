// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/** Fixed credentials for self-hosted EOLPC / Open Intercom, sent instead of OSC tokens. */
import { describe, test, expect } from 'vitest';
import { allUpstreamAuth, describeUpstreamAuth, upstreamAuthHeaders } from '../server/upstream-auth.mjs';
import { SECRET_SETTINGS } from '../server/secrets.mjs';

describe('upstreamAuthHeaders', () => {
  test('nothing set: no fixed headers (OSC behaviour unchanged)', () => {
    expect(allUpstreamAuth({})).toEqual({ ol: {}, ic: {} });
  });

  test('API keys become Bearer, per upstream', () => {
    const env = { EOLPC_API_KEY: ' ol-key ', INTERCOM_API_KEY: 'ic-key' };
    expect(upstreamAuthHeaders(env, 'ol')).toEqual({ authorization: 'Bearer ol-key' });
    expect(upstreamAuthHeaders(env, 'ic')).toEqual({ authorization: 'Bearer ic-key' });
    expect(upstreamAuthHeaders({ EOLPC_API_KEY: 'x' }, 'ic')).toEqual({});
  });

  test('auth header is parsed into one lower-case header, value may contain colons', () => {
    expect(upstreamAuthHeaders({ INTERCOM_AUTH_HEADER: 'X-Gateway: a:b' }, 'ic')).toEqual({ 'x-gateway': 'a:b' });
    expect(upstreamAuthHeaders({ EOLPC_API_KEY: 'k', EOLPC_AUTH_HEADER: 'X-Gw: s' }, 'ol')).toEqual({
      authorization: 'Bearer k',
      'x-gw': 's',
    });
  });

  test('malformed or clashing auth headers are refused without echoing the value', () => {
    for (const bad of ['no-colon-secret', ': secret', 'Bad Name: secret', 'X-A:', 'Host: secret']) {
      expect(() => upstreamAuthHeaders({ EOLPC_AUTH_HEADER: bad }, 'ol')).toThrow(/EOLPC_AUTH_HEADER/);
      try {
        upstreamAuthHeaders({ EOLPC_AUTH_HEADER: bad }, 'ol');
      } catch (err) {
        expect(err.message).not.toContain('secret');
      }
    }
    expect(() => upstreamAuthHeaders({ EOLPC_API_KEY: 'k', EOLPC_AUTH_HEADER: 'Authorization: x' }, 'ol')).toThrow(/not both/);
  });

  test('all four settings can come from a secret manager', () => {
    for (const s of ['EOLPC_API_KEY', 'INTERCOM_API_KEY', 'EOLPC_AUTH_HEADER', 'INTERCOM_AUTH_HEADER']) {
      expect(SECRET_SETTINGS).toContain(s);
    }
  });

  test('start log names the method, never the value', () => {
    expect(describeUpstreamAuth({ authorization: 'Bearer k' }, 'pat')).toBe('API key');
    expect(describeUpstreamAuth({ 'x-gw': 's' }, '')).toBe('x-gw header');
    expect(describeUpstreamAuth({}, 'pat')).toBe('OSC token');
    expect(describeUpstreamAuth({}, '')).toBe('none');
  });
});
