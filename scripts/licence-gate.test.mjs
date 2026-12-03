// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from './licence-gate.mjs';

const ok = (e) => assert.equal(evaluate(e).ok, true, e);
const bad = (e) => assert.equal(evaluate(e).ok, false, String(e));

test('allowed single licences', () => { ['MIT', 'ISC', 'Apache-2.0', 'AGPL-3.0-or-later', 'GPL-2.0+'].forEach(ok); });
test('OR passes if any branch is allowed', () => {
  ok('AFL-2.1 OR GPL-2.0-or-later');
  assert.deepEqual(evaluate('AFL-2.1 OR GPL-2.0-or-later').chosen, ['GPL-2.0-or-later']);
  ok('(MIT OR UNLICENSED)');
});
test('AND needs every branch', () => { ok('Apache-2.0 AND MIT'); bad('MIT AND SSPL-1.0'); });
test('WITH exceptions', () => { ok('Apache-2.0 WITH LLVM-exception'); bad('GPL-2.0-only WITH Classpath-exception-2.0'); });
test('failures', () => {
  ['GPL-2.0-only', 'GPL-2.0', 'LGPL-2.1', 'LGPL-2.0-only', 'UNLICENSED', 'SSPL-1.0', 'BUSL-1.1', 'CC-BY-NC-4.0',
    'AFL-2.1', '', undefined, null, 'MIT OR', '(MIT'].forEach(bad);
});
