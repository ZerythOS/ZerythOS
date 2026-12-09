// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins security review gate 4 N5 in the toolpath zone: a named import of getBuiltinModule from process/node:process sidesteps the
// process.getBuiltinModule property ban. Importing the process module at all is banned in src; the global stays usable.
// arch-lint-expect: no-restricted-imports=3
import { getBuiltinModule } from 'node:process';
import * as proc from 'process';
export { binding } from 'node:process';
void getBuiltinModule('node:net');
void proc;
