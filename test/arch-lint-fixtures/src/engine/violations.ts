// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// arch-lint-expect: no-restricted-imports=33, no-restricted-globals=5, import/no-mutable-exports=1, zeryth/arch-imports=2
import 'node:fs';
import 'node:fs/promises';
import 'node:process';
import 'node:child_process';
import 'node:os';
import 'node:net';
import '_http_agent';
import 'node:_http_agent';
import '_http_client';
import 'node:_http_client';
import '_http_common';
import 'node:_http_common';
import '_http_incoming';
import 'node:_http_incoming';
import '_http_outgoing';
import 'node:_http_outgoing';
import '_http_server';
import 'node:_http_server';
import '_tls_common';
import 'node:_tls_common';
import '_tls_wrap';
import 'node:_tls_wrap';
import 'inspector/promises';
import 'node:inspector/promises';
import 'ffi';
import 'node:ffi';
import 'wasi';
import 'node:wasi';
import '../../test/helpers/egress.ts';
import '../../../scripts/y.mjs';
import '../tools/read.ts';
import '../config/writer.ts';
import '../config/switch.ts';
process.exit(1);
void process.env['HOME'];
void globalThis.process;
void fetch('https://example.invalid/');
void global.process;
export let counter = 0;
