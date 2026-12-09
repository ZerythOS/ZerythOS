// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE (check-arch case): disable comments in a non-.ts file (security review gate 4 N7). The file type is banned
// under src/ anyway, but the disable scan must not depend on the extension: line 5 must be reported.
// oxlint-disable-next-line zeryth/arch-imports
export {};
