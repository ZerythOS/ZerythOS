// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// arch-lint-expect: no-restricted-imports=9, no-restricted-globals=5, import/no-mutable-exports=1
import 'node:fs';
import 'node:fs/promises';
import 'node:process';
import 'node:child_process';
import 'node:os';
import 'node:net';
import '../tools/read.ts';
import '../config/writer.ts';
import '../config/switch.ts';
process.exit(1);
void process.env['HOME'];
void globalThis.process;
void fetch('https://example.invalid/');
void global.process;
export let counter = 0;
