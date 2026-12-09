// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins security review finding 6: package.json "imports" aliases (#name) hide a path from the zone globs. Banned by the ^# regex pattern;
// scripts/check-arch.mjs also rejects any "imports" field and any tsconfig paths/baseUrl/rootDirs.
// arch-lint-expect: no-restricted-imports=4, zeryth/arch-imports=4
import '#test/x';
import '#internal/net';
void import('#test/x');
export * from '#test/x';
