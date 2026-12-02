// SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
// SPDX-License-Identifier: Apache-2.0

/**
 * CONTRIBUTING section 2: every source file starts with the EOLPC SPDX header.
 * Code is Apache-2.0, Markdown documentation CC-BY-4.0. Files that cannot hold
 * a comment (JSON, generated Companion configs) and the licence texts are exempt.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const HOLDER = 'SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project';
const EXEMPT = /(^LICENSES\/|^LICENSE$|^NOTICE$|\.json$|\.companionconfig$)/;

const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
  .split('\n')
  .filter((f) => f && !EXEMPT.test(f));

describe('SPDX licence headers', () => {
  test.each(files)('%s', (file) => {
    const head = readFileSync(file, 'utf8').split(/\r?\n/).slice(0, 8).join('\n');
    const licence = file.endsWith('.md') ? 'CC-BY-4.0' : 'Apache-2.0';
    expect(head).toContain(HOLDER);
    expect(head).toContain(`SPDX-License-Identifier: ${licence}`);
  });
});
