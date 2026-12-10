// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Pins what `npm pack` puts in the package (atlas-redesign 8.6 "build" job: bundle + npm pack). The file list must be
// exactly PACK_FILES: no source, tests, scripts, configs, env files or stray build output can ride along, and the
// bundle, the licence and every notice file must be there. Run after `npm run build`.
// npm runs with the same isolation as the e2e (test/e2e/boot.e2e.ts): only PATH from the caller, a private HOME, TMPDIR
// and cache, and user/global npmrc paths that do not exist, so no developer or runner npm config reaches it.
//
// Usage: node scripts/check-pack.mjs   Exit 0 when the list matches, 1 otherwise.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const PACK_FILES = ['LICENSE', 'README.md', 'TRADEMARKS.md', 'bin/zeryth', 'dist/THIRD_PARTY_NOTICES', 'dist/zeryth.mjs', 'package.json'];
// The launcher is the installed entry: the packed file is executable and starts with this shebang line.
export const LAUNCHER_MODE = 0o755;
export const LAUNCHER_SHEBANG = '#!/bin/sh';

// The environment npm runs with, everything under `work` (a fresh private directory).
export function isolatedNpmEnv(work, path = process.env.PATH ?? '') {
  return {
    PATH: path,
    HOME: join(work, 'home'),
    TMPDIR: join(work, 'tmp'),
    npm_config_cache: join(work, 'npm-cache'),
    npm_config_userconfig: join(work, 'no-user-npmrc'),
    npm_config_globalconfig: join(work, 'no-global-npmrc'),
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
  };
}

// Verdict on the parsed `npm pack --dry-run --json` output: a list of problems (empty when it matches).
export function packProblems(report, pkg) {
  if (!Array.isArray(report) || report.length !== 1) return ['npm pack --json did not describe exactly one package'];
  const r = report[0];
  const problems = [];
  if (r.name !== pkg.name || r.version !== pkg.version) problems.push('packed ' + String(r.name) + '@' + String(r.version) + ', package.json is ' + pkg.name + '@' + pkg.version);
  const files = Array.isArray(r.files) ? r.files.map((f) => f.path).sort() : [];
  for (const f of PACK_FILES) if (!files.includes(f)) problems.push('missing from the package: ' + f + (f.startsWith('dist/') ? ' (run npm run build first)' : ''));
  for (const f of files) if (!PACK_FILES.includes(f)) problems.push('unexpected file in the package: ' + f);
  if (JSON.stringify(r.bundled ?? []) !== '[]') problems.push('the package bundles node_modules: ' + JSON.stringify(r.bundled));
  if (pkg.bin?.zeryth !== 'bin/zeryth' || Object.keys(pkg.bin ?? {}).length !== 1) problems.push('package.json bin must be exactly { "zeryth": "bin/zeryth" }');
  const launcher = Array.isArray(r.files) ? r.files.find((f) => f.path === 'bin/zeryth') : undefined;
  if (launcher !== undefined && launcher.mode !== LAUNCHER_MODE) problems.push('the packed launcher has mode ' + (typeof launcher.mode === 'number' ? launcher.mode.toString(8) : String(launcher.mode)) + ', expected ' + LAUNCHER_MODE.toString(8));
  return problems;
}

// The launcher file itself: it starts with the shebang line and is not a script for another interpreter.
export function launcherProblems(bytes) {
  const first = bytes.toString('utf8', 0, Math.min(bytes.length, 64)).split('\n')[0];
  return first === LAUNCHER_SHEBANG ? [] : ['bin/zeryth must start with ' + LAUNCHER_SHEBANG + ', it starts with ' + JSON.stringify(first)];
}

// The npm invocation, in one place so the test can pin it: no scripts, no tarball written, isolated environment.
export function packCommand(work) {
  return { cmd: 'npm', args: ['pack', '--dry-run', '--json', '--ignore-scripts'], env: isolatedNpmEnv(work) };
}

function main() {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const work = mkdtempSync(join(tmpdir(), 'zeryth-check-pack-'));
  let r;
  try {
    for (const d of ['home', 'tmp', 'npm-cache']) mkdirSync(join(work, d));
    const { cmd, args, env } = packCommand(work);
    r = spawnSync(cmd, args, { cwd: ROOT, env, encoding: 'utf8', timeout: 120_000 });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  if (r.error !== undefined || r.status !== 0) {
    console.error('check-pack: FAIL npm pack --dry-run exited ' + String(r.status) + ': ' + String(r.error ?? r.stderr).slice(0, 1000));
    process.exit(1);
  }
  let report;
  try {
    report = JSON.parse(r.stdout);
  } catch {
    console.error('check-pack: FAIL npm pack --json printed no JSON');
    process.exit(1);
  }
  const problems = [...packProblems(report, pkg), ...launcherProblems(readFileSync(join(ROOT, 'bin', 'zeryth')))];
  if (problems.length > 0) {
    for (const p of problems) console.error('check-pack: FAIL ' + p);
    process.exit(1);
  }
  console.log('check-pack: ok (' + PACK_FILES.join(', ') + ')');
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
