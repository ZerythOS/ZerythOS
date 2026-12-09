// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins the disable-directive hole. An inline disable comment silences JS-plugin rules (and every other rule), so this
// file is rejected by NEITHER oxlint rule even though every line is a violation. The ban on the comments themselves is
// scripts/check-arch.mjs (checks/disable-directive and checks/disable-directive-ext in the self-test), which does a plain text scan.
// arch-lint-gap: oxlint-disable comments suppress zeryth/arch-imports and no-restricted-imports. Closed by scripts/check-arch.mjs.
// oxlint-disable-next-line zeryth/arch-imports
void import(('node:net'));
// eslint-disable-next-line zeryth/arch-imports, no-restricted-imports
void import(('node:net'));
void import('data:x'); // oxlint-disable-line zeryth/arch-imports, no-restricted-imports
/* oxlint-disable zeryth/arch-imports */
void import(('node:vm'));
