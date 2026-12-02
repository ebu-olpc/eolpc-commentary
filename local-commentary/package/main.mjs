// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Local commentary as one program file (Node.js built in; see build.mjs).
 *
 * Opened from anywhere (e.g. Downloads), it installs itself for this user in
 * one fixed folder, then starts that copy:
 *   Windows  %LOCALAPPDATA%\OpenCommentary\app\LocalCommentary.exe
 *   Linux    ~/.local/share/open-commentary/app/local-commentary
 * A newer copy replaces an older one; an older one never replaces a newer one.
 * The installed copy registers the opencommentary: link, fetches MediaMTX (and
 * ffmpeg on Windows if there is none) into bin/ next to itself, and runs the
 * helper. No administrator rights needed.
 *
 *   LocalCommentary [--launch <opencommentary://… url>]
 *   LocalCommentary --version
 *   LocalCommentary --uninstall     removes the program and the link (keeps the settings)
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VERSION, compareVersions, installDir } from '../paths.mjs';
import { exe, fetchFfmpeg, fetchMediamtx, onPath } from '../tools.mjs';

globalThis.__LOCAL_COMMENTARY_PACKAGED__ = true;
process.title = 'Local commentary';

const win = process.platform === 'win32';
const DIR = installDir();
const TARGET = path.join(DIR, win ? 'LocalCommentary.exe' : 'local-commentary');
const LINK_KEY = 'HKCU\\Software\\Classes\\opencommentary';
const DESKTOP_FILE = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'applications', 'opencommentary.desktop');

// A single executable sees itself as argv[0], and on some versions again as argv[1].
const args = process.argv.slice(1);
if (args.length && path.resolve(args[0]) === path.resolve(process.execPath)) args.shift();

/** Removes copies an update renamed away; each stays while it still runs. */
const removeOld = () => {
  const base = `${path.basename(TARGET)}.old`;
  for (const name of fs.existsSync(DIR) ? fs.readdirSync(DIR) : []) {
    if (!name.startsWith(base)) continue;
    try {
      fs.rmSync(path.join(DIR, name), { force: true });
    } catch { /* still running */ }
  }
};

const samePath =(a, b) => (win ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));

/** Version of the installed copy, or null if there is none (or it does not run). */
function installedVersion() {
  if (!fs.existsSync(TARGET)) return null;
  const r = spawnSync(TARGET, ['--version'], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

function installSelf() {
  fs.mkdirSync(DIR, { recursive: true });
  // A running program file cannot be overwritten on Windows, but it can be renamed.
  removeOld();
  if (fs.existsSync(TARGET)) {
    if (fs.existsSync(`${TARGET}.old`)) fs.renameSync(TARGET, `${TARGET}.old-${Date.now()}`);
    else fs.renameSync(TARGET, `${TARGET}.old`);
  }
  fs.copyFileSync(process.execPath, `${TARGET}.new`);
  fs.renameSync(`${TARGET}.new`, TARGET);
  if (!win) fs.chmodSync(TARGET, 0o755);
}

/** The opencommentary: link starts the installed copy (per user). */
function registerLink() {
  if (win) {
    const reg = (...a) => spawnSync('reg', ['add', ...a, '/f'], { windowsHide: true }).status === 0;
    const ok =
      reg(LINK_KEY, '/ve', '/d', 'URL:Local commentary') &&
      reg(LINK_KEY, '/v', 'URL Protocol', '/d', '') &&
      reg(`${LINK_KEY}\\shell\\open\\command`, '/ve', '/d', `"${TARGET}" --launch "%1"`);
    if (!ok) console.log('WARNING: could not register the opencommentary: link; the commentator page cannot start Local commentary.');
    return;
  }
  if (process.platform === 'linux') {
    // Desktop entry quoting: backslash before " ` $ and \ inside a quoted argument.
    const quoted = `"${TARGET.replace(/(["`$\\])/g, '\\$1')}"`;
    fs.mkdirSync(path.dirname(DESKTOP_FILE), { recursive: true });
    fs.writeFileSync(
      DESKTOP_FILE,
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Local commentary',
        'Comment=Connects the commentator page to an SRT production',
        `Exec=${quoted} --launch %u`,
        'Terminal=true',
        'NoDisplay=true',
        'MimeType=x-scheme-handler/opencommentary;',
        '',
      ].join('\n'),
    );
    const r = spawnSync('xdg-mime', ['default', 'opencommentary.desktop', 'x-scheme-handler/opencommentary'], { stdio: 'ignore' });
    if (r.status !== 0) console.log('WARNING: xdg-mime failed; the commentator page cannot start Local commentary. Start this program yourself.');
    spawnSync('update-desktop-database', [path.dirname(DESKTOP_FILE)], { stdio: 'ignore' });
  }
}

function unregisterLink() {
  if (win) spawnSync('reg', ['delete', LINK_KEY, '/f'], { stdio: 'ignore', windowsHide: true });
  else fs.rmSync(DESKTOP_FILE, { force: true });
}

async function ensureTools() {
  const bin = path.join(DIR, 'bin');
  if (!process.env.MEDIAMTX_PATH && !fs.existsSync(path.join(bin, exe('mediamtx')))) await fetchMediamtx(bin);
  if (process.env.FFMPEG_PATH || fs.existsSync(path.join(bin, exe('ffmpeg'))) || onPath('ffmpeg')) return;
  if (!(await fetchFfmpeg(bin))) {
    console.log('ffmpeg is needed. Install it with your package manager, e.g.: sudo apt install ffmpeg');
  }
}

async function main() {
  if (args.includes('--version')) {
    console.log(VERSION);
    return 0;
  }
  if (args.includes('--uninstall')) {
    unregisterLink();
    if (samePath(process.execPath, TARGET) && win) {
      // A running program cannot delete itself on Windows: remove the folder once it has quit.
      spawn('cmd', ['/c', `ping -n 3 127.0.0.1 >nul & rmdir /s /q "${DIR}"`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else {
      fs.rmSync(DIR, { recursive: true, force: true });
    }
    console.log(`Local commentary was removed (${DIR}). Its settings are kept.`);
    return 0;
  }

  if (!samePath(process.execPath, TARGET)) {
    const installed = installedVersion();
    if (!installed || compareVersions(VERSION, installed) > 0) {
      console.log(installed ? `Updating Local commentary ${installed} → ${VERSION}` : `Installing Local commentary ${VERSION} in ${DIR}`);
      installSelf();
    } else if (compareVersions(VERSION, installed) < 0) {
      console.log(`Local commentary ${installed} is already installed (newer than this ${VERSION}); starting that one.`);
    }
    // The installed copy does the rest in this same window.
    return spawnSync(TARGET, args, { stdio: 'inherit' }).status ?? 1;
  }

  removeOld();
  // Tests run a copy without taking over the link.
  if (!process.env.LOCAL_COMMENTARY_NO_LINK) registerLink();
  await ensureTools();
  await import('../helper.mjs');
  return null; // the helper keeps running
}

async function pressEnter() {
  if (!process.stdin.isTTY) return;
  console.log('Press Enter to close this window.');
  await new Promise((resolve) => process.stdin.once('data', resolve));
}

main()
  .then((code) => {
    if (code != null) process.exit(code);
  })
  .catch(async (err) => {
    console.error(`Local commentary could not start: ${err.message}`);
    await pressEnter();
    process.exit(1);
  });
