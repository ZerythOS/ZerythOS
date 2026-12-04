// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// arch-lint-expect: no-restricted-imports=4, typescript/no-require-imports=1
import 'node:vm';
import 'vm2';
import 'node:module';
import '../tools/read.ts';
void require('node:net');
