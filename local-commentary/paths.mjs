// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/** Version and folders of Local commentary, shared by helper.mjs and the packaged program. */
import os from 'node:os';
import path from 'node:path';

export const VERSION = '0.4.2';

/** Settings (allowed sites, logs, MediaMTX config): one folder per user. */
export function dataDir(env = process.env) {
  if (env.LOCAL_COMMENTARY_DATA) return env.LOCAL_COMMENTARY_DATA;
  if (process.platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'OpenCommentary');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'OpenCommentary');
  return path.join(env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'open-commentary');
}

/** Where the packaged program installs itself (with its tools in bin/). */
export const installDir = (env = process.env) => path.join(dataDir(env), 'app');

/** -1, 0 or 1 for dotted version numbers ("0.10.0" > "0.9.1"). */
export function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return Math.sign(d);
  }
  return 0;
}
