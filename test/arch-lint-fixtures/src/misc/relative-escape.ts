// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins fix 1: a relative specifier must resolve inside the zone's src/ directory. The first six leave it; the last
// four stay inside and must be clean.
// arch-lint-expect: zeryth/arch-imports=6
import '../../outside.ts';
import '../../../src/x.ts';
import '../..';
import '../../..';
void import('../../../outside.ts');
export * from '../../x.ts';
import './clean.ts';
import '../misc/clean.ts';
import '.';
import '..';
