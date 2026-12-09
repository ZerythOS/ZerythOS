// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE (check-arch case): inline disable comments silence the architecture rules, so they are banned under src/.
// arch-lint-gap: the disable comments below silence oxlint; scripts/check-arch.mjs must reject the file.
// oxlint-disable-next-line zeryth/arch-imports
void import(('node:net'));
/* eslint-disable no-restricted-imports */
void import('node:net'); // oxlint-disable-line zeryth/arch-imports
/* oxlint-disable */
// oxlint-enable
