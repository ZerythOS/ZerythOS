// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins security review finding 4: repl is an eval backdoor. Banned in every src zone (test zones may keep it).
// arch-lint-expect: no-restricted-imports=2
import 'repl';
import 'node:repl';
