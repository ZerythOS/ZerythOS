// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins security review finding 3: node:sqlite allowExtension + loadExtension is a dlopen.
// arch-lint-expect: no-restricted-imports=2
import { DatabaseSync } from 'node:sqlite';
import 'sqlite';
void DatabaseSync;
