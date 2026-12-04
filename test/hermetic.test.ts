// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const XDG = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR'] as const;

describe('hermetic environment', () => {
  it('HOME is a fresh temp dir', () => {
    const home = process.env['HOME'];
    expect(home).toBeDefined();
    expect(homedir()).toBe(home);
    expect(home?.startsWith(tmpdir() + sep)).toBe(true);
    expect(statSync(home ?? '').isDirectory()).toBe(true);
  });

  it('every XDG base dir is inside the temp HOME area and exists', () => {
    const home = process.env['HOME'] ?? '';
    const root = join(home, '..');
    for (const k of XDG) {
      const v = process.env[k];
      expect(v, k).toBeDefined();
      expect(v?.startsWith(root + sep), k).toBe(true);
      expect(existsSync(v ?? ''), k).toBe(true);
    }
  });

  it('ambient proxy and CA variables are scrubbed', () => {
    for (const k of Object.keys(process.env)) {
      expect(k).not.toMatch(/^(ZERYTH_|(HTTP|HTTPS|ALL|NO)_PROXY$)/i);
    }
    expect(process.env['NODE_EXTRA_CA_CERTS']).toBeUndefined();
  });

  it('a file written in one test (marker)', () => {
    writeFileSync(join(process.env['HOME'] ?? '', 'marker'), 'x');
    expect(existsSync(join(process.env['HOME'] ?? '', 'marker'))).toBe(true);
  });

  it('is gone in the next test: each test gets its own HOME', () => {
    expect(existsSync(join(process.env['HOME'] ?? '', 'marker'))).toBe(false);
  });
});
