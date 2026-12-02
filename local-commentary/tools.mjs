// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Downloads the tools Local commentary uses into a bin folder, checked against
 * the releases' checksums. Used by fetch-tools.mjs and the packaged program.
 *   MediaMTX  pinned version
 *   ffmpeg    Windows only (BtbN's GPL build, about 200 MB); elsewhere the package manager's ffmpeg
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MEDIAMTX_VERSION = 'v1.21.2';
const win = process.platform === 'win32';
export const exe = (name) => (win ? `${name}.exe` : name);

const platform = () => {
  const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
  if (!arch) throw new Error(`No MediaMTX build for ${process.arch}`);
  if (win) return { name: `windows_${arch}`, ext: 'zip' };
  if (process.platform === 'darwin') return { name: `darwin_${arch}`, ext: 'tar.gz' };
  return { name: `linux_${arch}`, ext: 'tar.gz' };
};

async function download(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** The checksum listed for `file` in a sha256sum-style list. */
const listedSum = (sums, file) =>
  sums.toString().split(/\r?\n/).find((l) => l.trim().endsWith(file))?.split(/\s+/)[0];
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** Unpacks an archive into a fresh temp folder (tar handles zip on Windows 10+). */
function unpack(archive, file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-commentary-'));
  const p = path.join(dir, file);
  fs.writeFileSync(p, archive);
  // Windows' own tar (bsdtar); a GNU tar from Git Bash would read "C:" as a host name.
  const tar = win ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const r = spawnSync(tar, ['-xf', p, '-C', dir], { stdio: 'inherit', windowsHide: true });
  if (r.status !== 0) throw new Error(`could not unpack ${file}`);
  return dir;
}

const findFile = (dir, name) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const f = findFile(p, name);
      if (f) return f;
    } else if (e.name === name) return p;
  }
  return null;
};

export async function fetchMediamtx(bin, log = console.log) {
  const { name, ext } = platform();
  const file = `mediamtx_${MEDIAMTX_VERSION}_${name}.${ext}`;
  const base = `https://github.com/bluenviron/mediamtx/releases/download/${MEDIAMTX_VERSION}`;
  log(`Downloading ${file}…`);
  const [archive, sums] = await Promise.all([download(`${base}/${file}`), download(`${base}/checksums.sha256`)]);
  const expected = listedSum(sums, file);
  if (!expected || expected !== sha256(archive)) throw new Error(`checksum mismatch for ${file}; not installed`);
  const dir = unpack(archive, file);
  fs.mkdirSync(bin, { recursive: true });
  fs.copyFileSync(path.join(dir, exe('mediamtx')), path.join(bin, exe('mediamtx')));
  if (!win) fs.chmodSync(path.join(bin, exe('mediamtx')), 0o755);
  fs.copyFileSync(path.join(dir, 'LICENSE'), path.join(bin, 'MEDIAMTX-LICENSE'));
  fs.rmSync(dir, { recursive: true, force: true });
  log(`MediaMTX ${MEDIAMTX_VERSION} → ${path.join(bin, exe('mediamtx'))} (checksum OK)`);
}

/** Windows only; returns false elsewhere (use the package manager's ffmpeg). */
export async function fetchFfmpeg(bin, log = console.log) {
  if (!win) return false;
  const base = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest';
  const file = 'ffmpeg-master-latest-win64-gpl.zip';
  log(`Downloading ${file} (about 200 MB)…`);
  const [archive, sums] = await Promise.all([download(`${base}/${file}`), download(`${base}/checksums.sha256`)]);
  const expected = listedSum(sums, file);
  if (!expected || expected !== sha256(archive)) throw new Error('ffmpeg checksum mismatch; not installed');
  const dir = unpack(archive, file);
  fs.mkdirSync(bin, { recursive: true });
  fs.copyFileSync(findFile(dir, 'ffmpeg.exe'), path.join(bin, 'ffmpeg.exe'));
  fs.rmSync(dir, { recursive: true, force: true });
  log(`ffmpeg → ${path.join(bin, 'ffmpeg.exe')} (checksum OK)`);
  return true;
}

/** First match on PATH, or null. */
export function onPath(name) {
  const r = spawnSync(win ? 'where' : 'which', [name], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.split(/\r?\n/).find(Boolean)?.trim() || null : null;
}
