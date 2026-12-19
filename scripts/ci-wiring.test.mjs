// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Pins how CI and package.json wire the architecture lint (security review gate 5 F3, F4). A lint script that is never called, or an
// npm install that a committed .npmrc can redirect, would pass every other test.
//   - every job that runs npm refuses repo-supplied package-manager config first (.npmrc, .yarnrc*, pnpm-*, and
//     npm-shrinkwrap.json, which npm ci prefers to package-lock.json: security review gate 6 G1); the guard's shell snippet is executed
//     here against temp git repositories, and fails closed when "git ls-files" or the file list cannot be produced (G4);
//   - every "npm ci" is "npm ci --ignore-scripts --registry=https://registry.npmjs.org/", every "npm audit" names the
//     registry too;
//   - the lint job runs check-arch, run-oxlint and the self-test after the install; package.json chains them in "lint";
//   - the build job bundles and checks the package contents, the e2e-headless job runs the built-binary boot smoke, each
//     after the install (atlas-redesign 8.6 jobs "build" and "e2e-headless");
//   - the security job runs test/security/** after the install, and the non-required macos-launcher job runs the launcher
//     files; both hold the job properties below: contents: read only, no persisted credentials, no
//     pull_request_target, every action pinned to a commit;
//   - one Node floor in three places: the self-check's NODE_FLOOR, engines.node and every node-version in the workflow.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ci = parse(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const REGISTRY = '--registry=https://registry.npmjs.org/';
const GUARD = 'Refuse repo-supplied package-manager config (before any npm command)';
const runs = (job) => job.steps.map((s) => (typeof s.run === 'string' ? s.run : ''));
// An npm command: "npm" at the start of a line of a run script.
const NPM_CMD = /^\s*npm\s/m;
const npmJobs = Object.entries(ci.jobs).filter(([, j]) => runs(j).some((r) => NPM_CMD.test(r)));

test('the npm jobs are the expected eight', () => {
  assert.deepEqual(npmJobs.map(([n]) => n).sort(), ['build', 'deps-audit', 'e2e-headless', 'licence-gate', 'lint', 'macos-launcher', 'security', 'unit']);
});

test('every npm ci and npm audit pins the public registry; npm ci never runs install scripts', () => {
  let ciCount = 0;
  for (const [name, job] of npmJobs) {
    for (const r of runs(job)) {
      if (/\bnpm ci\b/.test(r)) {
        ciCount += 1;
        assert.equal(r.trim(), 'npm ci --ignore-scripts ' + REGISTRY, name);
      }
      if (/\bnpm audit\b/.test(r)) assert.ok(r.trim().endsWith(' ' + REGISTRY), name);
    }
  }
  assert.equal(ciCount, 7);
});

test('every npm job runs the package-manager config guard before its first npm command', () => {
  const snippets = new Set();
  for (const [name, job] of npmJobs) {
    const firstNpm = runs(job).findIndex((r) => NPM_CMD.test(r));
    const guard = job.steps.findIndex((s) => s.name === GUARD);
    assert.ok(guard >= 0 && guard < firstNpm, name + ': guard at ' + String(guard) + ', first npm step at ' + String(firstNpm));
    snippets.add(job.steps[guard].run);
  }
  assert.equal(snippets.size, 1, 'all jobs carry the same guard');
});

// opts.git: false leaves the directory without a repository ("git ls-files" fails). opts.runnerTemp: the RUNNER_TEMP value
// (default: a fresh directory outside the repository; null leaves it unset). opts.full returns the whole spawn result
// instead of the exit status.
function runGuard(files, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-guard-'));
  const temp = mkdtempSync(join(tmpdir(), 'ci-guard-runner-'));
  try {
    for (const f of files) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), 'x\n');
    }
    if (opts.git !== false) {
      const g = spawnSync('git', ['init', '-q'], { cwd: dir });
      assert.equal(g.status, 0);
      if (files.length > 0) assert.equal(spawnSync('git', ['add', '-f', '--', ...files], { cwd: dir }).status, 0);
    }
    const snippet = npmJobs[0][1].steps.find((s) => s.name === GUARD).run;
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(dir) };
    delete env.RUNNER_TEMP;
    if (opts.runnerTemp !== null) env.RUNNER_TEMP = opts.runnerTemp ?? temp;
    // opts.grepExit: a grep that exits with this status (an error other than "no match") ahead of the real one in PATH.
    if (opts.grepExit !== undefined) {
      writeFileSync(join(temp, 'grep'), '#!/bin/sh\nexit ' + String(opts.grepExit) + '\n', { mode: 0o755 });
      env.PATH = temp + ':' + String(process.env.PATH);
    }
    // GitHub runs "run:" with bash -e.
    const r = spawnSync('bash', ['-e', '-c', snippet], { cwd: dir, encoding: 'utf8', env });
    return opts.full === true ? r : r.status;
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(temp, { recursive: true, force: true });
  }
}

test('the guard fails on .npmrc, .yarnrc*, pnpm-* and npm-shrinkwrap.json anywhere in the index, and passes without them', () => {
  const banned = ['.npmrc', 'a/.npmrc', '.NPMRC', '.yarnrc', '.yarnrc.yml', 'b/.yarnrc.yaml', 'pnpm-lock.yaml', 'c/pnpm-workspace.yaml', 'PNPM-x'];
  // G1: npm ci prefers npm-shrinkwrap.json to package-lock.json.
  banned.push('npm-shrinkwrap.json', 'd/npm-shrinkwrap.json', 'NPM-SHRINKWRAP.JSON');
  for (const f of banned) {
    assert.equal(runGuard(['README.md', f]), 1, f);
    // The guard greps the newline-separated list, so the offending path is printed. A grep over the NUL-separated list
    // still matches (binary-file mode) but only reports "binary file matches".
    assert.ok(runGuard(['README.md', f], { full: true }).stdout.split('\n').includes(f), 'the guard prints ' + f);
  }
  for (const files of [[], ['README.md'], ['npmrc', 'x.npmrc.md', 'a/yarnrc', 'pnpm', 'apnpm-x', '.npmrc.d/x', 'npm-shrinkwrap.json5', 'npm-shrinkwrap.json.md', 'my-npm-shrinkwrap.json', 'shrinkwrap.json', 'package-lock.json']]) {
    assert.equal(runGuard(files), 0, files.join(','));
  }
});

test('the guard fails closed when git ls-files or the file list cannot be produced (G4)', () => {
  // Not a repository: "git ls-files" exits 128. With "git ls-files | grep" under bash -e this read as "no match" (exit 0).
  assert.notEqual(runGuard(['README.md'], { git: false }), 0);
  // RUNNER_TEMP unset or not a writable directory: the redirect fails.
  assert.notEqual(runGuard(['README.md'], { runnerTemp: null }), 0);
  assert.notEqual(runGuard(['README.md'], { runnerTemp: join(tmpdir(), 'ci-guard-no-such-dir', 'x') }), 0);
  // grep failing (exit 2, or killed): not "no match".
  for (const grepExit of [2, 127, 141]) assert.equal(runGuard(['README.md'], { grepExit }), 1, 'grep exit ' + String(grepExit));
  assert.equal(runGuard(['README.md'], { grepExit: 1 }), 0, 'grep exit 1 is "no match"');
});

test('the guard does not pipe git ls-files (bash -e has no pipefail), covers npm-shrinkwrap.json, and is the same in all eight jobs (G1, G4)', () => {
  const snippet = npmJobs[0][1].steps.find((s) => s.name === GUARD).run;
  const code = snippet.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');
  assert.doesNotMatch(code, /git ls-files[^\n]*\|/);
  assert.match(code, /^git ls-files -z > "\$RUNNER_TEMP\/files"$/m);
  assert.match(code, /npm-shrinkwrap\\\.json/);
  assert.match(code, /^grep -iE '[^'\n]*' "\$RUNNER_TEMP\/files\.txt" \|\| rc=\$\?$/m);
  assert.equal(npmJobs.length, 8);
  for (const [name, job] of npmJobs) assert.equal(job.steps.find((s) => s.name === GUARD)?.run, snippet, name);
});

test('the lint job runs check-arch, run-oxlint and the self-test after the install', () => {
  const r = runs(ci.jobs.lint);
  const at = (cmd) => r.findIndex((x) => x.trim() === cmd);
  const install = at('npm ci --ignore-scripts ' + REGISTRY);
  assert.ok(install >= 0);
  for (const cmd of ['npm run lint:arch-checks', 'npm run oxlint', 'npm run lint:arch-selftest']) assert.ok(at(cmd) > install, cmd);
});

test('the build job bundles and checks the package; the e2e-headless job runs the boot smoke; both after the install', () => {
  for (const [job, cmds] of [['build', ['npm run build', 'npm run check:pack']], ['e2e-headless', ['npm run test:e2e']]]) {
    const r = runs(ci.jobs[job]);
    const at = (cmd) => r.findIndex((x) => x.trim() === cmd);
    const install = at('npm ci --ignore-scripts ' + REGISTRY);
    assert.ok(install >= 0, job);
    let prev = install;
    for (const cmd of cmds) {
      assert.ok(at(cmd) > prev, job + ': ' + cmd);
      prev = at(cmd);
    }
    assert.deepEqual(ci.jobs[job].permissions, { contents: 'read' }, job);
    assert.equal(ci.jobs[job]['runs-on'], 'ubuntu-24.04', job);
  }
  assert.equal(pkg.scripts.build, 'node scripts/build.mjs');
  assert.equal(pkg.scripts['check:pack'], 'node scripts/check-pack.mjs');
  assert.equal(pkg.scripts['test:e2e'], 'vitest run --config test/e2e/vitest.config.ts');
  assert.ok(!pkg.scripts.test.includes('test:e2e'), 'npm test (the unit job) stays unit-only');
  const check = pkg.scripts.check.split(' && ');
  for (const step of ['npm run build', 'npm run check:pack', 'npm run test:e2e']) assert.ok(check.includes(step), step);
});

test('the security job runs the security tests after the install; check runs them too; the unit job does not', () => {
  const r = runs(ci.jobs.security);
  const at = (cmd) => r.findIndex((x) => x.trim() === cmd);
  const install = at('npm ci --ignore-scripts ' + REGISTRY);
  assert.ok(install >= 0);
  assert.ok(at('npm run test:security') > install);
  assert.equal(pkg.scripts['test:security'], 'vitest run --config test/security/vitest.config.ts');
  assert.ok(pkg.scripts.check.split(' && ').includes('npm run test:security'), 'npm run check includes the security tests');
  assert.ok(!pkg.scripts.test.includes('test:security'), 'npm test (the unit job) stays unit-only');
  assert.ok(!pkg.scripts['test:e2e'].includes('security'));
  assert.equal(ci.jobs.security['runs-on'], 'ubuntu-24.04');
});

test('the macos-launcher job runs the four launcher files after the install, on macos-15, and is not a gate on anything else', () => {
  const job = ci.jobs['macos-launcher'];
  assert.equal(job['runs-on'], 'macos-15');
  const r = runs(job);
  const install = r.findIndex((x) => x.trim() === 'npm ci --ignore-scripts ' + REGISTRY);
  assert.ok(install >= 0);
  const run = r.findIndex((x) => x.trim().startsWith('npm run test:security -- '));
  assert.ok(run > install);
  const files = r[run].trim().split(' -- ')[1].split(' ');
  assert.deepEqual(files, ['test/security/L-1-permission.e2e.ts', 'test/security/L-4-launcher-env.e2e.ts', 'test/security/L-4-launcher-mechanics.e2e.ts', 'test/security/L-5-root-grants.e2e.ts']);
  for (const [name, j] of Object.entries(ci.jobs)) assert.ok(!(j.needs ?? []).includes('macos-launcher'), name + ' does not wait for the macOS job');
});

test('security and macos-launcher have contents: read only, no persisted credentials, pinned actions, and the workflow has no pull_request_target', () => {
  assert.deepEqual(ci.permissions, {});
  const triggers = Object.keys(ci.on ?? ci[true] ?? {});
  assert.ok(!triggers.includes('pull_request_target'), 'triggers: ' + triggers.join(', '));
  assert.ok(!JSON.stringify(ci).includes('pull_request_target'));
  for (const name of ['security', 'macos-launcher']) {
    const job = ci.jobs[name];
    assert.deepEqual(job.permissions, { contents: 'read' }, name);
    assert.equal(typeof job['timeout-minutes'], 'number', name);
    assert.equal(job.secrets, undefined, name);
    const checkout = job.steps.find((x) => typeof x.uses === 'string' && x.uses.startsWith('actions/checkout@'));
    assert.ok(checkout, name + ' checks out');
    assert.equal(checkout.with['persist-credentials'], false, name);
    for (const step of job.steps) {
      if (step.uses !== undefined) assert.match(step.uses, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, name + ': ' + step.uses);
      assert.equal(step.env === undefined || !JSON.stringify(step.env).includes('secrets.'), true, name + ': no secret in the environment');
    }
  }
});

test('one Node floor in three places: the self-check, engines.node and every node-version in the workflow', () => {
  const src = readFileSync(join(root, 'src/cli/selfcheck.ts'), 'utf8');
  const floor = /export const NODE_FLOOR = '(\d+\.\d+\.\d+)';/.exec(src)?.[1];
  assert.ok(floor, 'NODE_FLOOR is a plain constant in selfcheck.ts');
  assert.equal(pkg.engines.node, '>=' + floor + ' <' + String(Number(floor.split('.')[0]) + 1));
  const pins = [];
  for (const [name, job] of Object.entries(ci.jobs)) {
    for (const step of job.steps) if (step.with?.['node-version'] !== undefined) pins.push([name, step.with['node-version']]);
  }
  assert.ok(pins.length >= 8, 'node-version pins: ' + String(pins.length));
  for (const [name, v] of pins) assert.equal(v, floor, name);
  // The sandbox and the lockfile root entry carry the same engines.
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  assert.equal(lock.packages[''].engines.node, pkg.engines.node);
  assert.deepEqual(lock.packages[''].bin, pkg.bin);
});

test('the L-1 release test states the same floor as NODE_FLOOR', () => {
  const src = readFileSync(join(root, 'src/cli/selfcheck.ts'), 'utf8');
  const floor = /export const NODE_FLOOR = '(\d+)\.(\d+)\.(\d+)';/.exec(src);
  assert.ok(floor, 'NODE_FLOOR is a plain constant in selfcheck.ts');
  const [, major, minor, patch] = floor;
  const l1 = readFileSync(join(root, 'test/security/L-1-node-contract.test.ts'), 'utf8');
  assert.ok(l1.includes('expect(major).toBe(' + major + ');'), 'L-1 asserts major ' + major);
  assert.ok(
    l1.includes('expect(minor > ' + minor + ' || (minor === ' + minor + ' && patch >= ' + patch + ')).toBe(true);'),
    'L-1 asserts the ' + major + '.' + minor + '.' + patch + ' floor',
  );
});

test('package.json wires the scripts the lint job and npm test call', () => {
  assert.equal(pkg.scripts.oxlint, 'node scripts/run-oxlint.mjs');
  assert.equal(pkg.scripts['lint:arch-checks'], 'node scripts/check-arch.mjs');
  assert.equal(pkg.scripts['lint:arch-selftest'], 'node scripts/arch-lint-selftest.mjs');
  assert.equal(pkg.scripts['test:scripts'], 'node --test "scripts/*.test.mjs"');
  const lint = pkg.scripts.lint.split(' && ');
  for (const step of ['npm run lint:arch-checks', 'npm run oxlint', 'npm run lint:arch-selftest']) assert.ok(lint.includes(step), step);
});

// The gitleaks guard in the "secrets" job (no npm there) has the same shape and the same fail-closed requirement (G4).
const GL_GUARD = 'Refuse repo-supplied gitleaks config or ignore files';
const glSnippet = () => ci.jobs.secrets.steps.find((s) => s.name === GL_GUARD).run;

function runGlGuard(files, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gl-guard-'));
  const temp = mkdtempSync(join(tmpdir(), 'gl-guard-runner-'));
  try {
    for (const f of files) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), 'x\n');
    }
    if (opts.git !== false) {
      assert.equal(spawnSync('git', ['init', '-q'], { cwd: dir }).status, 0);
      if (files.length > 0) assert.equal(spawnSync('git', ['add', '-f', '--', ...files], { cwd: dir }).status, 0);
    }
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(dir) };
    delete env.RUNNER_TEMP;
    if (opts.runnerTemp !== null) env.RUNNER_TEMP = opts.runnerTemp ?? temp;
    // opts.grepExit: a grep that exits with this status (an error other than "no match") ahead of the real one in PATH.
    if (opts.grepExit !== undefined) {
      writeFileSync(join(temp, 'grep'), '#!/bin/sh\nexit ' + String(opts.grepExit) + '\n', { mode: 0o755 });
      env.PATH = temp + ':' + String(process.env.PATH);
    }
    return spawnSync('bash', ['-e', '-c', glSnippet()], { cwd: dir, encoding: 'utf8', env }).status;
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(temp, { recursive: true, force: true });
  }
}

test('the gitleaks guard fails on .gitleaks.toml and .gitleaksignore anywhere, passes without them, and fails closed (G4)', () => {
  for (const f of ['.gitleaks.toml', 'a/.gitleaks.toml', '.gitleaksignore', 'b/.gitleaksignore']) assert.equal(runGlGuard(['README.md', f]), 1, f);
  for (const files of [[], ['README.md'], ['gitleaks.toml', 'x.gitleaksignore.md', '.gitleaks.tomlx']]) assert.equal(runGlGuard(files), 0, files.join(','));
  assert.notEqual(runGlGuard(['README.md'], { git: false }), 0, 'outside a repository');
  assert.notEqual(runGlGuard(['README.md'], { runnerTemp: null }), 0, 'RUNNER_TEMP unset');
  assert.notEqual(runGlGuard(['README.md'], { runnerTemp: join(tmpdir(), 'gl-guard-no-such-dir', 'x') }), 0, 'RUNNER_TEMP unusable');
  for (const grepExit of [2, 127, 141]) assert.equal(runGlGuard(['README.md'], { grepExit }), 1, 'grep exit ' + String(grepExit));
  assert.equal(runGlGuard(['README.md'], { grepExit: 1 }), 0, 'grep exit 1 is "no match"');
  const code = glSnippet().split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');
  assert.doesNotMatch(code, /git ls-files[^\n]*\|/);
});
