// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Fails if a non-merge commit in BASE..HEAD lacks a Signed-off-by line.
// Env: BASE_SHA (optional; empty or all zeros means "only HEAD"), HEAD_SHA (default HEAD).
import { execFileSync } from 'node:child_process';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8' });
const head = process.env.HEAD_SHA || 'HEAD';
const base = process.env.BASE_SHA || '';
const range = base && !/^0+$/.test(base) ? [base + '..' + head] : ['-1', head];

const shas = git('rev-list', '--no-merges', ...range).split('\n').filter(Boolean);
const missing = shas.filter((sha) => !/^Signed-off-by: .+ <.+>$/m.test(git('show', '-s', '--format=%B', sha)));
if (missing.length) {
  console.error('check-dco: commits without Signed-off-by:');
  for (const s of missing) console.error('  ' + s);
  process.exit(1);
}
console.log('check-dco: ok (' + shas.length + ' commit(s))');
