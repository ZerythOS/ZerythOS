// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: clean control for scripts/check-arch.mjs (must pass: plain string specifiers only).
// arch-lint-expect: none
export const ok = 1;
void import('./ok.ts');
