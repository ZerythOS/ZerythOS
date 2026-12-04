// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins M2 (src to test/scripts laundering). Relative, bare-rooted and absolute forms, with and without extension,
// static, dynamic literal, re-export and type imports all fire. The look-alike names at the end must stay silent.
// arch-lint-expect: no-restricted-imports=27, zeryth/arch-imports=23
import '../../test/helpers/egress.ts';
import '../../test/helpers/egress';
import '../../test/helpers/egress.js';
import '../../test/helpers';
import '../../test';
import '../../../test/x';
import '../../../../../test/x.ts';
import './test/x.ts';
import 'test/x.ts';
import '/abs/repo/test/x.ts';
import '../../scripts/y.mjs';
import '../../../scripts/y.mjs';
import '../../scripts/y';
import '../../scripts';
import './scripts/y.mjs';
import 'scripts/y.mjs';
import '/abs/repo/scripts/y.mjs';
import '~/test/x';
import '../../test/arch-lint-fixtures/src/net/allowed.ts';
import '../../tests/x.ts';
import '../../scripts-extra/y.mjs';
import '../../latest/x.ts';
import '../../src/test-utils.ts';
import '../../src/contest/x.ts';
void import('../../test/helpers/egress.ts');
void import('../../scripts/y.mjs');
export * from '../../test/helpers/egress.ts';
export { x } from '../../scripts/y.mjs';
import type { T } from '../../test/helpers/egress.ts';
declare const t: T;
void t;
