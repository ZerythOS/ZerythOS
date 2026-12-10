// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import { defineConfig } from 'vitest/config';

// Hermetic by construction (atlas-redesign 8.6): every test gets a temp HOME and XDG dirs
// (test/setup/*), and a guard throws on any non-loopback connect.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // The security job (test/security/vitest.config.ts) runs these, on the pinned Node release and the packed binary.
    exclude: ['**/node_modules/**', 'test/security/**'],
    globalSetup: ['./test/setup/global-setup.ts'],
    setupFiles: ['./test/setup/setup.ts'],
    // Child processes, not worker threads: process.chdir() works and a crash stays contained.
    pool: 'forks',
    isolate: true,
    passWithNoTests: false,
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
  },
});
