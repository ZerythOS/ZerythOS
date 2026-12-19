// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The `security` CI job: the launcher, the permission model and the environment and root rules, tested on the Node
// release the project pins and on the packed binary. Same hermetic setup as the unit config (temp HOME/XDG, env
// allowlist, network guard in the test process); the binary and the mock run as separate processes.
// One file at a time: the e2e files write the repository's dist/ through the real build.
export default defineConfig({
  root: resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'),
  test: {
    include: ['test/security/**/*.test.ts', 'test/security/**/*.e2e.ts'],
    globalSetup: ['./test/setup/global-setup.ts'],
    setupFiles: ['./test/setup/setup.ts'],
    pool: 'forks',
    isolate: true,
    fileParallelism: false,
    passWithNoTests: false,
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
    testTimeout: 60_000,
    hookTimeout: 300_000,
  },
});
