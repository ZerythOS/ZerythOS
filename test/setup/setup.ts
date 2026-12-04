// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Runs inside every test worker before each test file.
// - installs the network guard (non-loopback connect, DNS and fetch throw)
// - gives every single test a fresh temp HOME and XDG_* directories
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach } from 'vitest';
import { applyHermeticEnv, makeHermeticDirs } from '../support/hermetic-env.ts';
import { installNetworkGuard } from '../support/network-guard.ts';

const uninstall = installNetworkGuard();
afterAll(uninstall);

let current: string | undefined;

beforeEach(() => {
  current = mkdtempSync(join(tmpdir(), 'zeryth-test-'));
  applyHermeticEnv(process.env, makeHermeticDirs(current));
});

afterEach(() => {
  if (current !== undefined) rmSync(current, { recursive: true, force: true });
  current = undefined;
});
