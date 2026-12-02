#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * Downloads the tools Local commentary uses into bin/ next to this file:
 *   MediaMTX (pinned version, checked against the release's checksums)
 *   ffmpeg   only with --ffmpeg (a large download; any ffmpeg with SRT on PATH works too)
 * No administrator rights needed.
 *
 *   node fetch-tools.mjs [--ffmpeg]
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchFfmpeg, fetchMediamtx, onPath } from './tools.mjs';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'bin');

try {
  await fetchMediamtx(BIN);
  if (process.argv.includes('--ffmpeg')) {
    if (!(await fetchFfmpeg(BIN))) {
      console.log('ffmpeg: install it with your package manager (it needs SRT support: ffmpeg -protocols | grep srt).');
    }
  } else {
    const found = onPath('ffmpeg');
    console.log(found ? `ffmpeg found on PATH: ${found}` : 'ffmpeg not found on PATH. Run again with --ffmpeg to download it into bin/.');
  }
} catch (err) {
  console.error(`Failed: ${err.message}`);
  process.exit(1);
}
