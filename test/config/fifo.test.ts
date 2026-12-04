// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { testRoot } from './helpers.ts';
import { mkdirSync } from 'node:fs';

const LOAD_URL = pathToFileURL(join(import.meta.dirname, '..', '..', 'src', 'config', 'index.ts')).href;

describe('a FIFO in place of config.yaml (C1)', () => {
  it('is reported as not-a-file within 1 s instead of blocking the open', () => {
    mkdirSync(testRoot(), { recursive: true });
    execFileSync('mkfifo', [join(testRoot(), 'config.yaml')]);
    // A blocked open() blocks the whole thread, so the load runs in a child that can be killed.
    const script =
      'const m = await import(process.argv[1]);' +
      'const r = m.loadConfig({ env: process.env });' +
      'process.stdout.write(JSON.stringify(r.ok ? "ok" : r.issues[0].code));';
    const started = Date.now();
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script, LOAD_URL], {
      env: process.env,
      timeout: 1000,
      killSignal: 'SIGKILL',
      encoding: 'utf8',
    });
    expect(res.error, 'loadConfig did not return within 1 s').toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(res.stdout).toBe('"not-a-file"');
  });
});
