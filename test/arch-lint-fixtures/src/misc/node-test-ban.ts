// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins security review finding 7: node:test run() spawns processes. Banned in src zones.
// arch-lint-expect: no-restricted-imports=1
import { run } from 'node:test';
void run;
