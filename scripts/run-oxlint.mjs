// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Runs oxlint on an explicit file list (security review gate 4, N1). A directory scan is not used: oxlint 1.96.0 skips files under
// gitignored directories (even when they are tracked with git add -f), directories with a nested .gitignore or
// .eslintignore, and applies nested .oxlintrc.json/.jsonc/oxlint.config.ts files, so a directory scan can be told to lint
// nothing. Here:
//   - the file list comes from git (tracked plus untracked-not-ignored) for src/, test/ and vitest.config.ts, minus the
//     self-test fixtures, which arch-lint-selftest lints on purpose;
//   - oxlint gets the root config with -c and --disable-nested-config, and an explicit -f default: without a format oxlint
//     1.96.0 switches to GitHub annotations (::error file=...) when GITHUB_ACTIONS is set, which hides the diagnostics
//     from every parser here (a CI-only failure);
//   - the run fails unless oxlint reports that it linted exactly as many files as it was given, so a file oxlint drops
//     for any reason (an ignore file, a pattern, a future default) fails the lint instead of passing it.
// scripts/check-arch.mjs separately fails on ignored files under src/, nested lint configs and ignore files.
// The list builder (buildFileList), the oxlint argument list (oxlintArgs), the summary check (lintedCountError) and the
// verdict on the oxlint process (runVerdict) are exported for scripts/run-oxlint.test.mjs; arch-lint-selftest runs the
// whole script on temp git repositories (--root).
//
// Usage: node scripts/run-oxlint.mjs [--root <dir>]   (default: the repository root; oxlint always comes from this
// repository's node_modules). Exit status: oxlint's, or 1 when the file list or the file count is wrong.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OXLINT = join(HERE, '..', 'node_modules', 'oxlint', 'bin', 'oxlint');
const LINTABLE = /\.(?:[cm]?[jt]sx?)$/;
const EXCLUDE = 'test/arch-lint-fixtures/';
export const GIT_LS_ARGS = ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'src', 'test', 'vitest.config.ts'];

// From the NUL-separated `git ls-files` output: the sorted, de-duplicated lintable files, fixtures excluded, files gone
// from the work tree dropped (--cached also lists those). Returns { files } or { error } when the set is empty or partial.
export function buildFileList(listed, exists) {
  const files = [...new Set(listed.split('\0').filter(Boolean))]
    .filter((f) => LINTABLE.test(f) && !f.startsWith(EXCLUDE) && exists(f))
    .sort();
  if (!files.some((f) => f.startsWith('src/'))) return { error: 'no files under src/ in the git file list (refusing to lint an empty or partial set)' };
  if (!files.includes('vitest.config.ts')) return { error: 'vitest.config.ts is not in the git file list' };
  return { files };
}

export function oxlintArgs(files) {
  return ['-c', '.oxlintrc.json', '--disable-nested-config', '-f', 'default', '--type-aware', '--deny-warnings', ...files];
}

// oxlint's summary "Finished in <t> on <N> files ..." must name exactly `expected` files. ANSI colour codes are stripped
// first. Returns an error message, or undefined when the count matches.
export function lintedCountError(output, expected) {
  const plain = output.replace(/\u001b\[[0-9;]*m/g, '');
  const m = /Finished in .* on (\d+) files?\b/.exec(plain);
  if (m === null) return 'oxlint did not report how many files it linted (output format changed?)';
  if (Number(m[1]) !== expected) return 'oxlint linted ' + String(m[1]) + ' files but was given ' + String(expected) + ': some files were skipped';
  return undefined;
}

// Verdict on the spawnSync result of the oxlint run for `expected` files: { code, error }. Every path that is not a clean,
// fully counted oxlint exit is a failure: a spawn error, a kill by signal (status null), a missing or wrong summary
// count, or oxlint's own non-zero status (returned as the exit code, without an error message).
export function runVerdict(res, expected) {
  if (res.error !== undefined) return { code: 1, error: 'could not run oxlint: ' + String(res.error) };
  if (typeof res.status !== 'number') return { code: 1, error: 'oxlint was killed by ' + String(res.signal) };
  const countError = lintedCountError((res.stdout ?? '') + (res.stderr ?? ''), expected);
  if (countError !== undefined) return { code: 1, error: countError };
  return { code: res.status, error: undefined };
}

function die(msg) {
  console.error('run-oxlint: FAIL ' + msg);
  process.exit(1);
}

function main() {
  const argv = process.argv.slice(2);
  const i = argv.indexOf('--root');
  if (i >= 0 && argv[i + 1] === undefined) die('--root needs a path');
  const root = i >= 0 ? resolve(argv[i + 1] ?? '') : resolve(HERE, '..');

  let listed;
  try {
    listed = execFileSync('git', GIT_LS_ARGS, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    die('git ls-files failed: ' + String(e?.stderr ?? e));
  }
  const built = buildFileList(listed, (f) => existsSync(join(root, f)));
  if (built.error !== undefined) die(built.error);
  const files = built.files;

  const res = spawnSync(process.execPath, [OXLINT, ...oxlintArgs(files)], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  process.stdout.write(res.stdout ?? '');
  process.stderr.write(res.stderr ?? '');
  const v = runVerdict(res, files.length);
  if (v.error !== undefined) die(v.error);
  if (v.code !== 0) process.exit(v.code);
  console.log('run-oxlint: ok (' + String(files.length) + ' files, explicit list, root config only)');
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
