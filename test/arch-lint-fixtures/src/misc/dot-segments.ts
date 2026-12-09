// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins security review gate 5 F2: a "." / ".." / empty segment after the leading ./ ../ run is rejected, bare specifiers included
// (Node resolves "pkg/../../x" through a package without exports to the repository root). "./../../x" starts with "./",
// so it is resolved like any relative specifier and leaves the zone (only the rule resolves, so no-restricted-imports stays
// silent on it: 9 vs 10). The last two imports stay inside and must be clean.
// arch-lint-expect: no-restricted-imports=9, zeryth/arch-imports=10
import 'pkg/../x';
import 'pkg/./x';
import 'pkg//x';
import './../../x.ts';
import { t } from 'detect-libc/../../evil.ts';
void import('chai/../../evil.ts');
import './a/../b.ts';
import 'zod/';
export * from '@scope/pkg/../x';
import '';
import './../misc/clean.ts';
import '.././misc/clean.ts';
void t;
