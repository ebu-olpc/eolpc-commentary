#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Builds Local commentary as one program file per system, with Node.js built in
 * (Node's single executable applications), into local-commentary/dist/:
 *   LocalCommentary-windows-x64.exe
 *   local-commentary-linux-x64
 *   local-commentary-linux-arm64
 *
 *   npm run local-commentary:package [-- windows-x64 linux-x64 …]
 *
 * The code is bundled into one script (esbuild), turned into a blob by this
 * Node.js, and injected into the official Node.js binary of the same version
 * for each system (downloaded from nodejs.org, checked against SHASUMS256.txt).
 * Without code cache or snapshot, one blob suits every system.
 *
 * macOS is not built here: its binary must be signed again on a Mac after the
 * injection. Use install-macos.sh there for now.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { inject } from 'postject';
import { VERSION } from '../paths.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const WORK = path.join(ROOT, '.build');
const OUT = path.join(ROOT, 'dist');
const NODE = process.version;
const DIST = `https://nodejs.org/dist/${NODE}`;
// Node's documented SEA fuse.
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

const TARGETS = {
  'windows-x64': { file: 'win-x64/node.exe', out: 'LocalCommentary-windows-x64.exe' },
  'linux-x64': { file: `node-${NODE}-linux-x64.tar.gz`, inner: `node-${NODE}-linux-x64/bin/node`, out: 'local-commentary-linux-x64' },
  'linux-arm64': { file: `node-${NODE}-linux-arm64.tar.gz`, inner: `node-${NODE}-linux-arm64/bin/node`, out: 'local-commentary-linux-arm64' },
};

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

async function download(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** The official Node.js binary for a target, cached in .build/. */
async function nodeBinary(name, target, sums) {
  const cache = path.join(WORK, `node-${NODE}`, name, path.basename(target.inner ?? target.file));
  if (fs.existsSync(cache)) return cache;
  const expected = sums.split(/\r?\n/).find((l) => l.trim().endsWith(`  ${target.file}`))?.split(/\s+/)[0];
  if (!expected) throw new Error(`${target.file} is not listed in ${DIST}/SHASUMS256.txt`);
  console.log(`Downloading Node.js ${NODE} for ${name}…`);
  const data = await download(`${DIST}/${target.file}`);
  if (sha256(data) !== expected) throw new Error(`checksum mismatch for ${target.file}`);
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  if (!target.inner) {
    fs.writeFileSync(cache, data);
    return cache;
  }
  const tmp = fs.mkdtempSync(path.join(WORK, 'unpack-'));
  const archive = path.join(tmp, path.basename(target.file));
  fs.writeFileSync(archive, data);
  // Windows' own tar (bsdtar); a GNU tar from Git Bash would read "C:" as a host name.
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const r = spawnSync(tar, ['-xzf', archive, '-C', tmp, target.inner], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`could not unpack ${target.file}`);
  fs.copyFileSync(path.join(tmp, target.inner), cache);
  fs.rmSync(tmp, { recursive: true, force: true });
  return cache;
}

const wanted = process.argv.slice(2);
for (const w of wanted) if (!TARGETS[w]) throw new Error(`unknown target ${w} (${Object.keys(TARGETS).join(', ')})`);
const names = wanted.length ? wanted : Object.keys(TARGETS);

fs.mkdirSync(WORK, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

// 1. One script with everything (only Node's own modules stay outside).
const bundle = path.join(WORK, 'local-commentary.cjs');
await build({
  entryPoints: [path.join(HERE, 'main.mjs')],
  outfile: bundle,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  // helper.mjs reads import.meta.url only when it is not packaged.
  logOverride: { 'empty-import-meta': 'silent' },
  logLevel: 'warning',
});

// 2. The blob Node.js runs at start.
const blob = path.join(WORK, 'local-commentary.blob');
const config = path.join(WORK, 'sea-config.json');
fs.writeFileSync(
  config,
  JSON.stringify({ main: bundle, output: blob, disableExperimentalSEAWarning: true, useCodeCache: false, useSnapshot: false }, null, 2),
);
const sea = spawnSync(process.execPath, ['--experimental-sea-config', config], { stdio: 'inherit' });
if (sea.status !== 0) throw new Error('could not make the SEA blob');
const blobData = fs.readFileSync(blob);

// 3. One program file per system.
const sums = (await download(`${DIST}/SHASUMS256.txt`)).toString();
const lines = [];
for (const name of names) {
  const target = TARGETS[name];
  const out = path.join(OUT, target.out);
  fs.copyFileSync(await nodeBinary(name, target, sums), out);
  await inject(out, 'NODE_SEA_BLOB', blobData, { sentinelFuse: FUSE, overwrite: true });
  fs.chmodSync(out, 0o755);
  const data = fs.readFileSync(out);
  lines.push(`${sha256(data)}  ${target.out}`);
  console.log(`${target.out}: ${mb(data.length)}`);
}
// Keep the lines of files this run did not build.
const sumsFile = path.join(OUT, 'SHA256SUMS');
const built = new Set(names.map((n) => TARGETS[n].out));
const kept = fs.existsSync(sumsFile)
  ? fs.readFileSync(sumsFile, 'utf8').split('\n').filter((l) => l.trim() && !built.has(l.split(/\s+/)[1]) && fs.existsSync(path.join(OUT, l.split(/\s+/)[1])))
  : [];
fs.writeFileSync(sumsFile, `${[...kept, ...lines].sort((a, b) => a.split(/\s+/)[1].localeCompare(b.split(/\s+/)[1])).join('\n')}\n`);
fs.writeFileSync(path.join(OUT, 'VERSION'), `${VERSION}\n`);
console.log(`Local commentary ${VERSION} (Node.js ${NODE}) → ${OUT}`);
