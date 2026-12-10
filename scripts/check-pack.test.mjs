// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { LAUNCHER_MODE, PACK_FILES, isolatedNpmEnv, launcherProblems, packCommand, packProblems } from './check-pack.mjs';

const PKG = { name: 'zerythos', version: '0.0.0', bin: { zeryth: 'bin/zeryth' } };
const report = (files, over = {}) => [{ name: 'zerythos', version: '0.0.0', files: files.map((path) => ({ path, mode: path === 'bin/zeryth' ? LAUNCHER_MODE : 0o644 })), bundled: [], ...over }];

test('the exact file list passes', () => {
  assert.deepEqual(packProblems(report(PACK_FILES), PKG), []);
  assert.deepEqual(packProblems(report([...PACK_FILES].reverse()), PKG), []);
});

test('a missing bundle or notice file fails, and says to build first', () => {
  const p = packProblems(report(PACK_FILES.filter((f) => !f.startsWith('dist/'))), PKG);
  assert.deepEqual(p, ['missing from the package: dist/THIRD_PARTY_NOTICES (run npm run build first)', 'missing from the package: dist/zeryth.mjs (run npm run build first)']);
  assert.deepEqual(packProblems(report(PACK_FILES.filter((f) => f !== 'LICENSE')), PKG), ['missing from the package: LICENSE']);
});

test('any extra file fails', () => {
  for (const extra of ['src/cli/main.ts', 'test/e2e/boot.e2e.ts', '.env', 'dist/zeryth.mjs.map', 'scripts/build.mjs', 'THIRD_PARTY_NOTICES', 'node_modules/zod/index.js']) {
    assert.deepEqual(packProblems(report([...PACK_FILES, extra]), PKG), ['unexpected file in the package: ' + extra], extra);
  }
});

test('bundled node_modules, a wrong name/version, a wrong bin and a malformed report fail', () => {
  assert.equal(packProblems(report(PACK_FILES, { bundled: ['zod'] }), PKG).length, 1);
  assert.equal(packProblems(report(PACK_FILES, { version: '9.9.9' }), PKG).length, 1);
  assert.equal(packProblems(report(PACK_FILES), { ...PKG, bin: { zeryth: 'dist/other.mjs' } }).length, 1);
  assert.equal(packProblems(report(PACK_FILES), { ...PKG, bin: { zeryth: 'dist/zeryth.mjs' } }).length, 1, 'the bundle is no longer the bin: the launcher is');
  assert.equal(packProblems(report(PACK_FILES), { ...PKG, bin: { zeryth: 'bin/zeryth', x: 'bin/zeryth' } }).length, 1);
  assert.equal(packProblems(report(PACK_FILES), { ...PKG, bin: undefined }).length, 1);
  assert.deepEqual(packProblems([], PKG), ['npm pack --json did not describe exactly one package']);
  assert.deepEqual(packProblems({}, PKG), ['npm pack --json did not describe exactly one package']);
});

test('the launcher is in the package and in the list, executable', () => {
  assert.ok(PACK_FILES.includes('bin/zeryth'));
  assert.deepEqual(packProblems(report(PACK_FILES.filter((f) => f !== 'bin/zeryth')), PKG), ['missing from the package: bin/zeryth']);
  const withMode = (mode) => [{ ...report(PACK_FILES)[0], files: PACK_FILES.map((path) => ({ path, mode: path === 'bin/zeryth' ? mode : 0o644 })) }];
  assert.deepEqual(packProblems(withMode(0o755), PKG), []);
  for (const mode of [0o644, 0o700, 0o775, 0o777]) assert.equal(packProblems(withMode(mode), PKG).length, 1, mode.toString(8));
});

test('the launcher file must start with the sh shebang', () => {
  assert.deepEqual(launcherProblems(Buffer.from('#!/bin/sh\n# SPDX\n')), []);
  for (const first of ['#!/usr/bin/env node\n', '#!/bin/bash\n', '#!/bin/sh -e\n', '# no shebang\n', '\n#!/bin/sh\n', '']) assert.equal(launcherProblems(Buffer.from(first)).length, 1, JSON.stringify(first));
});

test('npm runs isolated: only PATH from the caller, private HOME/TMPDIR/cache, no user or global npmrc', () => {
  const env = isolatedNpmEnv('/w', '/bin');
  assert.deepEqual(env, {
    PATH: '/bin',
    HOME: '/w/home',
    TMPDIR: '/w/tmp',
    npm_config_cache: '/w/npm-cache',
    npm_config_userconfig: '/w/no-user-npmrc',
    npm_config_globalconfig: '/w/no-global-npmrc',
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
  });
});

test('the npm invocation uses the isolated env and never runs scripts or writes a tarball', () => {
  const c = packCommand('/w');
  assert.equal(c.cmd, 'npm');
  assert.deepEqual(c.env, isolatedNpmEnv('/w'));
  assert.ok(c.args.includes('--ignore-scripts'));
  assert.ok(c.args.includes('--dry-run'));
  assert.equal(c.args[0], 'pack');
});

test('main() runs the command packCommand describes', () => {
  const src = readFileSync(new URL('./check-pack.mjs', import.meta.url), 'utf8');
  assert.match(src, /const \{ cmd, args, env \} = packCommand\(work\);\s+r = spawnSync\(cmd, args, \{ cwd: ROOT, env,/);
});

test('the e2e uses the same npm isolation settings', () => {
  const e2e = readFileSync(new URL('../test/support/packed-binary.ts', import.meta.url), 'utf8');
  for (const key of Object.keys(isolatedNpmEnv('/w', '/bin')).filter((k) => k.startsWith('npm_config_'))) assert.ok(e2e.includes(key + ':'), key);
});
