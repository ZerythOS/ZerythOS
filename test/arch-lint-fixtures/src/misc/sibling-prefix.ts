// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins security review gate 4 N7: a sibling directory whose name starts with the zone root ("src-x", "srcx") is outside the zone.
// A prefix test without the path separator would accept all four.
// arch-lint-expect: zeryth/arch-imports=4
import '../../src-x/y.ts';
import '../../srcx.ts';
export * from '../../src-x/z.ts';
void import('../../src-other/w.ts');
