// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Local commentary program files for download (GET /download/local-commentary…),
 * so a commentator gets the program from the commentator page itself.
 *
 * The files are built by local-commentary/package/build.mjs into
 * local-commentary/dist/. They are too big for git, so the server builds them
 * itself in the background when the ones there are missing or of another
 * version (on Web Runner, after every deploy), and serves them once built.
 *
 * LOCAL_COMMENTARY_DOWNLOADS
 *   build  build when missing or outdated, then serve (default on OSC)
 *   serve  serve what is already built (default elsewhere: npm run local-commentary:package)
 *   off    no downloads
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { VERSION } from '../local-commentary/paths.mjs';

/** The program file per system, as build.mjs names them. */
export const PROGRAM_FILES = {
  'windows-x64': 'LocalCommentary-windows-x64.exe',
  'linux-x64': 'local-commentary-linux-x64',
  'linux-arm64': 'local-commentary-linux-arm64',
};

const RETRY_MS = 60 * 60_000;

/**
 * @param {{ root: string, env?: Record<string, string|undefined>, log?: (m: string) => void,
 *           buildCommand?: string[], retryMs?: number }} opts
 */
export function createDownloads({ root, env = process.env, log = console.log, buildCommand, retryMs = RETRY_MS }) {
  const mode = env.LOCAL_COMMENTARY_DOWNLOADS || (env.OSC_HOSTNAME ? 'build' : 'serve');
  const dist = path.join(root, 'local-commentary', 'dist');
  const command = buildCommand ?? [process.execPath, path.join(root, 'local-commentary', 'package', 'build.mjs'), ...Object.keys(PROGRAM_FILES)];
  /** @type {'off'|'missing'|'building'|'ready'|'failed'} */
  let state = mode === 'off' ? 'off' : 'missing';
  let error = '';
  let lastAttempt = 0;

  const builtVersion = () => {
    try {
      return fs.readFileSync(path.join(dist, 'VERSION'), 'utf8').trim();
    } catch {
      return '';
    }
  };
  const present = () => Object.values(PROGRAM_FILES).filter((f) => fs.existsSync(path.join(dist, f)));
  const current = () => builtVersion() === VERSION && present().length > 0;

  function build() {
    state = 'building';
    lastAttempt = Date.now();
    log(`[downloads] building Local commentary ${VERSION} program files…`);
    let output = '';
    const child = spawn(command[0], command.slice(1), { cwd: root, env: { ...process.env, ...env }, windowsHide: true });
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('error', (err) => finish(1, err.message));
    child.on('close', (code) => finish(code ?? 1, output));
    let done = false;
    function finish(code, text) {
      if (done) return;
      done = true;
      if (code === 0 && current()) {
        state = 'ready';
        error = '';
        log(`[downloads] Local commentary ${VERSION} ready: ${present().join(', ')}`);
      } else {
        state = 'failed';
        error = String(text).trim().split(/\r?\n/).slice(-3).join(' ') || `build exited with ${code}`;
        log(`[downloads] building Local commentary failed (retry in ${Math.round(retryMs / 60_000)} min): ${error}`);
      }
    }
  }

  /** Builds or rebuilds when needed; call at start (and again later to retry). */
  function start() {
    if (mode === 'off' || state === 'building') return;
    if (current()) {
      if (state !== 'ready') log(`[downloads] Local commentary ${VERSION}: ${present().join(', ')}`);
      state = 'ready';
      return;
    }
    if (mode !== 'build') {
      state = 'missing';
      return;
    }
    if (state === 'failed' && Date.now() - lastAttempt < retryMs) return;
    build();
  }

  function info() {
    if (state === 'ready' && !current()) state = 'missing';
    const files = state === 'ready'
      ? Object.entries(PROGRAM_FILES)
          .filter(([, file]) => fs.existsSync(path.join(dist, file)))
          .map(([system, file]) => ({ system, file, size: fs.statSync(path.join(dist, file)).size }))
      : [];
    return { version: VERSION, state, files, ...(state === 'failed' ? { error } : {}) };
  }

  /** GET /download/local-commentary (info) and /download/local-commentary/<file>. */
  function route(req, res, pathname) {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, { error: 'GET only' });
    start(); // retries a failed build once its wait is over
    if (pathname === '/download/local-commentary' || pathname === '/download/local-commentary/') return send(200, info());
    const name = pathname.slice('/download/local-commentary/'.length);
    if (!Object.values(PROGRAM_FILES).includes(name)) return send(404, { error: 'not found' });
    const file = path.join(dist, name);
    if (state !== 'ready' || !fs.existsSync(file)) {
      return send(503, {
        error: state === 'building' ? 'Local commentary is being prepared on the server. Try again in a few minutes.' : 'Local commentary is not available on this server.',
      });
    }
    const size = fs.statSync(file).size;
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': size,
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  }

  return { start, info, route, get mode() { return mode; } };
}
