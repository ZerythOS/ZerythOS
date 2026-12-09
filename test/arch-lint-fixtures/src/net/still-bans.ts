// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// arch-lint-expect: no-restricted-imports=12, typescript/no-require-imports=1, zeryth/arch-imports=2
import 'node:vm';
import 'vm2';
import 'node:module';
import '../tools/read.ts';
import 'ffi';
import 'node:ffi';
import 'wasi';
import 'node:wasi';
import 'child_process';
import 'node:child_process';
import '../../test/helpers/egress.ts';
import '../../../scripts/y.mjs';
void require('node:net');
