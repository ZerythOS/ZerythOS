// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins the findings 2-7 bans (data:/blob:/http(s):/file:, %, #, space, backslash, absolute, sqlite, repl, node:test) in the toolpath zone.
// arch-lint-expect: no-restricted-imports=14, zeryth/arch-imports=9
import 'data:text/javascript,export * from "node:vm"';
import 'blob:nodedata:0123';
import 'https://example.invalid/x.mjs';
import '../../tes%74/helpers/egress.ts';
import '#test/x';
import 'file:///etc/passwd';
import ' leading-space';
import '..\\..\\x';
import '/abs/x';
import 'sqlite';
import 'node:sqlite';
import 'repl';
import 'node:repl';
import 'node:test';
