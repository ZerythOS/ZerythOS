// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins security review finding 5: percent-encoded specifiers (tes%74 is test) slip past the zone globs. Banned by the regex pattern.
// arch-lint-expect: no-restricted-imports=4, zeryth/arch-imports=4
import '../../tes%74/helpers/egress.ts';
import 'node:ne%74';
import '../../script%73/y.mjs';
void import('./%2e%2e/%2e%2e/tes%74/x.ts');
