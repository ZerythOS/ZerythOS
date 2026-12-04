// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Runs once in the main vitest process, before any worker starts.
// Gives the whole run a private TMPDIR, plus a hermetic HOME/XDG baseline, so that even code
// that reads the environment while a test file is being imported never sees the real home.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyHermeticEnv, makeHermeticDirs } from '../support/hermetic-env.ts';

export default function globalSetup(): () => void {
  const root = mkdtempSync(join(tmpdir(), 'zeryth-test-run-'));
  const dirs = makeHermeticDirs(join(root, 'baseline'));
  const tmp = join(root, 'tmp');
  makeHermeticDirs(tmp); // creates the directory with 0700
  applyHermeticEnv(process.env, dirs);
  process.env['TMPDIR'] = tmp;
  return () => {
    rmSync(root, { recursive: true, force: true });
  };
}
