// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins security review M3: specifiers that the WHATWG URL parser normalises (leading/trailing space and C0, tab/newline removal,
// backslash to slash, scheme case) and file: URLs. Each one is rejected twice: by the allow-list regex in
// no-restricted-imports (every src zone) and by zeryth/arch-imports. The last two lines are plain and must stay clean.
// arch-lint-expect: no-restricted-imports=16, zeryth/arch-imports=14
import ' ../../test/helpers/egress.ts';
import '\u0001../../test/helpers/egress.ts';
import '../../te\tst/helpers/egress.ts';
import '../../te\nst/helpers/egress.ts';
import '../../te\rst/helpers/egress.ts';
import '../..\\test\\helpers\\egress.ts';
import '..\\..\\test\\x.ts';
import './x.ts ';
import 'file:///etc/passwd';
import 'FILE:///etc/passwd';
import ' data:text/javascript,export * from "node:net"';
import ' https://example.invalid/x.mjs';
void import('../../test\\helpers\\egress.ts');
export * from 'file:///etc/passwd';
import './plain.ts';
import 'node:path';
