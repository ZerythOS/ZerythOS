// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE (check-arch case): disable comments in a .cjs file (security review gate 4 N7). Lines 5 and 6 must be reported.
const r = require;
/* eslint-disable */
r('node:net'); // oxlint-disable-line
