// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins security review finding 2: data:/blob:/http(s): specifiers re-export any builtin. Banned by the regex pattern in every src zone.
// arch-lint-expect: no-restricted-imports=7, zeryth/arch-imports=7
import 'data:text/javascript,export * from "node:net"';
import 'DATA:text/javascript,export * from "node:net"';
import 'blob:nodedata:0123';
import 'https://example.invalid/x.mjs';
import 'http://example.invalid/x.mjs';
void import('data:text/javascript,export * from "node:net"');
export * from 'data:text/javascript,export * from "node:net"';
