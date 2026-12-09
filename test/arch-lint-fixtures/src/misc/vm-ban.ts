// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// arch-lint-expect: no-restricted-imports=6
import 'node:vm';
import vm from 'vm';
import 'vm2';
import 'isolated-vm';
import 'quickjs-emscripten';
import '@jitl/quickjs-wasmfile-release-sync';
void vm;
