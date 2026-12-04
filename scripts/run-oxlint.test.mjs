// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Unit tests for scripts/run-oxlint.mjs (security review gate 5 F4): the git list filter, the oxlint arguments, the summary-line
// check and the verdict on the oxlint process. arch-lint-selftest runs the whole script on temp git repositories.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GIT_LS_ARGS, buildFileList, lintedCountError, oxlintArgs, runVerdict } from './run-oxlint.mjs';

const all = () => true;
const z = (...f) => f.join('\0') + '\0';

test('the git list covers tracked and untracked-not-ignored files under src/, test/ and vitest.config.ts', () => {
  assert.deepEqual(GIT_LS_ARGS, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'src', 'test', 'vitest.config.ts']);
});

test('buildFileList keeps lintable files, sorted and de-duplicated, and drops fixtures and deleted files', () => {
  const listed = z(
    'vitest.config.ts',
    'src/b.ts',
    'src/a.ts',
    'src/a.ts',
    'test/x.mjs',
    'test/y.cjs',
    'test/z.js',
    'test/w.tsx',
    'test/v.mts',
    'test/u.cts',
    'test/data.json',
    'src/README.md',
    'test/arch-lint-fixtures/src/f.ts',
    'src/gone.ts',
  );
  const r = buildFileList(listed, (f) => f !== 'src/gone.ts');
  assert.deepEqual(r, {
    files: ['src/a.ts', 'src/b.ts', 'test/u.cts', 'test/v.mts', 'test/w.tsx', 'test/x.mjs', 'test/y.cjs', 'test/z.js', 'vitest.config.ts'],
  });
});

test('buildFileList refuses an empty list or one without src/ or without vitest.config.ts', () => {
  assert.match(buildFileList('', all).error ?? '', /no files under src\//);
  assert.match(buildFileList(z('vitest.config.ts', 'test/a.ts'), all).error ?? '', /no files under src\//);
  assert.match(buildFileList(z('src/a.ts', 'test/a.ts'), all).error ?? '', /vitest\.config\.ts is not in the git file list/);
  assert.match(buildFileList(z('src/a.ts', 'vitest.config.ts'), (f) => f !== 'src/a.ts').error ?? '', /no files under src\//);
  assert.match(buildFileList(z('srcx/a.ts', 'vitest.config.ts'), all).error ?? '', /no files under src\//);
});

test('oxlintArgs pins the root config, disables nested configs, forces the default format and passes the files last', () => {
  assert.deepEqual(oxlintArgs(['src/a.ts', 'vitest.config.ts']), [
    '-c',
    '.oxlintrc.json',
    '--disable-nested-config',
    '-f',
    'default',
    '--type-aware',
    '--deny-warnings',
    'src/a.ts',
    'vitest.config.ts',
  ]);
});

test('lintedCountError accepts the exact count only', () => {
  const line = (n, unit = 'files') => 'Found 0 warnings and 0 errors.\nFinished in 208ms on ' + String(n) + ' ' + unit + ' with 118 rules using 12 threads.\n';
  assert.equal(lintedCountError(line(24), 24), undefined);
  assert.equal(lintedCountError(line(1, 'file'), 1), undefined);
  assert.match(lintedCountError(line(23), 24) ?? '', /linted 23 files but was given 24: some files were skipped/);
  assert.match(lintedCountError(line(25), 24) ?? '', /linted 25 files but was given 24/);
  assert.match(lintedCountError(line(0), 1) ?? '', /linted 0 files but was given 1/);
});

test('lintedCountError fails when the summary line is missing or changed', () => {
  assert.match(lintedCountError('', 1) ?? '', /did not report how many files/);
  assert.match(lintedCountError('Found 0 warnings and 0 errors.\n', 1) ?? '', /did not report how many files/);
  assert.match(lintedCountError('Finished in 5ms on many files\n', 1) ?? '', /did not report how many files/);
  assert.match(lintedCountError('Linted 3 files in 5ms\n', 3) ?? '', /did not report how many files/);
});

test('lintedCountError reads the count through ANSI colour codes', () => {
  const esc = '\u001b';
  const colour = 'Finished in ' + esc + '[1m208ms' + esc + '[0m on ' + esc + '[38;2;225;80;80;1m24' + esc + '[0m files with 118 rules.\n';
  assert.equal(lintedCountError(colour, 24), undefined);
  assert.match(lintedCountError(colour, 23) ?? '', /linted 24 files but was given 23/);
});

test('runVerdict fails on a spawn error, a kill, a bad count, and passes oxlint\'s own status through', () => {
  const done = 'Finished in 5ms on 2 files with 1 rules using 1 threads.\n';
  assert.deepEqual(runVerdict({ status: 0, signal: null, stdout: done, stderr: '' }, 2), { code: 0, error: undefined });
  assert.deepEqual(runVerdict({ status: 1, signal: null, stdout: done, stderr: '' }, 2), { code: 1, error: undefined });
  assert.deepEqual(runVerdict({ status: 3, signal: null, stdout: '', stderr: done }, 2), { code: 3, error: undefined });
  const spawn = runVerdict({ error: new Error('ENOENT'), status: null, signal: null, stdout: done, stderr: '' }, 2);
  assert.equal(spawn.code, 1);
  assert.match(spawn.error ?? '', /could not run oxlint: Error: ENOENT/);
  // Killed after printing a matching summary: still a failure, never exit 0.
  const killed = runVerdict({ status: null, signal: 'SIGKILL', stdout: done, stderr: '' }, 2);
  assert.equal(killed.code, 1);
  assert.match(killed.error ?? '', /killed by SIGKILL/);
  const short = runVerdict({ status: 0, signal: null, stdout: done, stderr: '' }, 3);
  assert.equal(short.code, 1);
  assert.match(short.error ?? '', /linted 2 files but was given 3/);
  const none = runVerdict({ status: 0, signal: null, stdout: 'Found 0 warnings and 0 errors.\n', stderr: '' }, 2);
  assert.equal(none.code, 1);
  assert.match(none.error ?? '', /did not report how many files/);
});
