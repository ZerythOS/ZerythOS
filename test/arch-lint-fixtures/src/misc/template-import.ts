// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins security review finding 1: import(`node:net`) (a template literal with no ${}) passes every no-restricted-imports ban.
// Closed by the zeryth/arch-imports JS plugin (scripts/oxlint-zeryth-arch.mjs), which rejects every non-string-literal specifier.
// arch-lint-expect: zeryth/arch-imports=2
void import(`node:net`);
void import(`node:vm`);
