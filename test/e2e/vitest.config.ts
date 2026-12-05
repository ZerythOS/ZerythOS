// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// E2E, built binary (atlas-redesign 8.6 Test layers; P0 = boot smoke, P1 adds the test/security e2e files). Same hermetic setup as the unit config (temp
// HOME/XDG, env allowlist, network guard in the test process); the binary and the mock run as separate processes.
// The security e2e files run here until the `security` CI job lands (P1-02); that job then takes test/security/** and
// this list goes back to test/e2e/** only, so each file runs in exactly one job.
// One file at a time: the e2e writes the repository's dist/ through the real build.
export default defineConfig({
  root: resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'),
  test: {
    include: ['test/e2e/**/*.e2e.ts', 'test/security/**/*.e2e.ts'],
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
