// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins security review M4: a package.json "exports" self-reference ("zerythos/x") aliases a bare name to any path, test/ included.
// The lint rejects every spelling of the package's own name. Look-alikes stay clean.
// arch-lint-expect: zeryth/arch-imports=6
import 'zerythos/h';
import { x } from 'zerythos';
import 'ZerythOS/h';
void import('zerythos/engine');
export * from 'zerythos/z';
export { y } from 'zerythos/y';
void x;
import 'zerythos-extra';
import 'zeryth';
import 'my-zerythos/x';
