// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// arch-lint-expect: no-restricted-imports=2, no-restricted-globals=1
import 'node:net';
import 'node:vm';
void fetch('https://example.invalid/');
