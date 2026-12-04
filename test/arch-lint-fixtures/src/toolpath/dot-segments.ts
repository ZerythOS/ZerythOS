// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins security review gate 5 F2 for the .oxlintrc.json deny regex in this zone: both no-restricted-imports and zeryth/arch-imports
// reject a "." / ".." / empty segment after the leading ./ ../ run, bare specifiers included.
// arch-lint-expect: no-restricted-imports=5, zeryth/arch-imports=5
import 'pkg/../x';
import 'pkg/./x';
import 'pkg//x';
void import('detect-libc/../../evil.ts');
export * from 'zod/';
