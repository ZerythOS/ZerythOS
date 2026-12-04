// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Negative self-test for the architecture lint (atlas-redesign A-24, P0 exit criterion).
//
// Lints test/arch-lint-fixtures with the REAL .oxlintrc.json and fails unless:
//   - oxlint exits 1 (lint errors found; a crash or a clean run both fail this check), and
//   - for every fixture, the architecture rules fire exactly as the fixture's header says:
//       // arch-lint-expect: rule=N, other-rule=M     exact counts of architecture-rule findings
//       // arch-lint-expect: none                     the architecture rules must stay silent (allowed zone)
//       // arch-lint-gap: <why>                       known oxlint gap: must stay silent; fails when oxlint
//                                                     starts to catch it, so the gap list stays honest
//   - every architecture rule fires in at least one fixture (a rule can't be dropped unnoticed).
//   - scripts/check-arch.mjs (the checks oxlint cannot express: disable comments, tsconfig/package.json/lockfile aliasing,
//     node_modules, ignored files, dot-segments and non-.ts files under src/, lint configs and ignore files anywhere)
//     rejects each planted case under test/arch-lint-fixtures/checks/<case>/ with the expected "file:line" findings, and
//     passes the clean controls. Cases that need a git index, an ignore file or a lint config (which would act on the
//     repository itself if committed) are generated in a temp repository.
//   - scripts/run-oxlint.mjs, run end to end on a temp git repository (security review gate 5 F4), lints a tracked file under a
//     gitignored directory, an untracked file, a .mjs under test/, a file next to a nested config that turns the rule off
//     and vitest.config.ts, skips the fixtures and a file deleted from the work tree, and fails because of them; with no
//     file under src/ it refuses to run.
// The oxlint run loads the zeryth JS plugin (scripts/oxlint-zeryth-arch.mjs) from the config together with typeAware linting.
// It gets an explicit list of the fixture files, the root config only (--disable-nested-config), and must report that it
// linted every one of them.
// Only the ARCH_RULES below are compared. Other diagnostics (type-aware noise on fixtures) are ignored.
//
// Usage: node scripts/arch-lint-selftest.mjs [--config <path>]
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = 'test/arch-lint-fixtures';
const ARCH_RULES = [
  'no-restricted-imports',
  'no-restricted-globals',
  'no-restricted-properties',
  'typescript/no-require-imports',
  'typescript/no-implied-eval',
  'import/no-dynamic-require',
  'import/no-mutable-exports',
  'no-eval',
  'no-new-func',
  'zeryth/arch-imports',
];

// scripts/check-arch.mjs negative runs. Each case dir is a miniature repository root. "exit" is the required status and
// "expect" lists "file:line" prefixes that must each appear in a "check-arch: FAIL" line (and nothing else may fail).
// The optional "text" lists substrings that must appear somewhere in stderr (the reason a finding gives, not just where).
const CHECK_CASES = [
  { dir: 'clean', exit: 0, expect: [] },
  { dir: 'tsconfig-paths', exit: 1, expect: ['tsconfig.json:1: tsconfig "paths"'] },
  { dir: 'tsconfig-baseurl', exit: 1, expect: ['tsconfig.json:1: tsconfig "baseUrl"'] },
  { dir: 'tsconfig-rootdirs', exit: 1, expect: ['tsconfig.json:1: tsconfig "rootDirs"'] },
  // L5: extends into a directory the repository scan skips; \u-escaped key; JSONC comments and trailing commas.
  { dir: 'tsconfig-extends', exit: 1, expect: ['tsconfig.json:1: tsconfig "paths"'] },
  { dir: 'tsconfig-escaped-key', exit: 1, expect: ['tsconfig.json:1: tsconfig "paths"'] },
  { dir: 'tsconfig-jsonc', exit: 1, expect: ['tsconfig.json:1: tsconfig "baseUrl"'] },
  // A tsconfig that tsc cannot resolve fails loudly instead of being skipped.
  { dir: 'tsconfig-broken', exit: 1, expect: ['tsconfig.json:1: tsc could not resolve this config cleanly'] },
  { dir: 'package-imports', exit: 1, expect: ['package.json:1: package.json "imports"'] },
  // M4: package.json "exports" self-reference; nested package.json under src/.
  { dir: 'exports-self-reference', exit: 1, expect: ['package.json:1: package.json "exports"'] },
  { dir: 'nested-package-json', exit: 1, expect: ['src/pkg/package.json:1: package.json under src/'] },
  // Disable comments (they silence the plugin, so only a text scan can catch them): lines 5, 7, 8, 9, 10.
  {
    dir: 'disable-directive',
    exit: 1,
    expect: ['src/x.ts:5:', 'src/x.ts:7:', 'src/x.ts:8:', 'src/x.ts:9:', 'src/x.ts:10:'],
  },
  // N7: the disable scan does not depend on the file extension (.mts and .cjs are also banned as file types).
  {
    dir: 'disable-directive-ext',
    exit: 1,
    expect: ['src/x.mts:1: file type', 'src/x.mts:5: inline lint-disable', 'src/y.cjs:1: file type', 'src/y.cjs:5: inline lint-disable', 'src/y.cjs:6: inline lint-disable'],
  },
];
const PKG = { 'package.json': '{"name":"g","private":true}\n' };

// L6: src/**/node_modules. A committed fixture cannot carry it (.gitignore), so these are built in a temp git repository.
const GENERATED_CASES = [
  {
    name: 'node-modules-tracked',
    git: 'add-force',
    files: { 'src/ok.ts': 'export const ok = 1;\n', 'src/node_modules/evil/index.ts': 'export {};\n', 'package.json': '{"name":"g","private":true}\n' },
    exit: 1,
    expect: ['src/node_modules:1:'],
  },
  {
    name: 'node-modules-untracked',
    git: 'none',
    files: { 'src/ok.ts': 'export const ok = 1;\n', 'src/deep/node_modules/evil/index.js': 'export {};\n', 'package.json': '{"name":"g","private":true}\n' },
    exit: 1,
    expect: ['src/deep/node_modules:1:'],
  },
  {
    // In the index but gone from the work tree: only the git ls-files scan can see it.
    name: 'node-modules-index-only',
    git: 'add-force-then-delete',
    remove: ['src/node_modules'],
    files: { 'src/ok.ts': 'export const ok = 1;\n', 'src/node_modules/evil/index.ts': 'export {};\n', 'package.json': '{"name":"g","private":true}\n' },
    exit: 1,
    expect: ['src/node_modules:1:'],
  },
  {
    name: 'no-node-modules',
    git: 'add-force',
    files: { 'src/ok.ts': 'export const ok = 1;\n', 'package.json': '{"name":"g","private":true}\n' },
    exit: 0,
    expect: [],
  },
  // N1: files a directory scan would skip. Ignored paths under src/, tracked (git add -f) or not.
  {
    name: 'ignored-tracked',
    git: 'add-force',
    files: { ...PKG, '.gitignore': 'build/\n.cache/\n', 'src/ok.ts': 'export const ok = 1;\n', 'src/build/evil.ts': 'export {};\n' },
    exit: 1,
    expect: ['src/build/evil.ts:1: file under src/ is tracked but matches an ignore rule'],
  },
  {
    name: 'ignored-untracked',
    git: 'none',
    files: { ...PKG, '.gitignore': 'build/\n', 'src/ok.ts': 'export const ok = 1;\n', 'src/build/evil.ts': 'export {};\n' },
    exit: 1,
    expect: ['src/build/evil.ts:1: ignored file under src/'],
  },
  // N1: dot-segments under src/.
  {
    name: 'dot-segment',
    git: 'add-force',
    files: { ...PKG, 'src/ok.ts': 'export const ok = 1;\n', 'src/.hidden/x.ts': 'export {};\n', 'src/a/.b.ts': 'export {};\n' },
    exit: 1,
    expect: ['src/.hidden/x.ts:1: dot-segment ".hidden"', 'src/a/.b.ts:1: dot-segment ".b.ts"'],
  },
  // N1: lint configs and ignore files outside the two allowed root files, on disk.
  {
    name: 'lint-control-files',
    git: 'none',
    files: {
      ...PKG,
      'src/ok.ts': 'export const ok = 1;\n',
      '.oxlintrc.json': '{}\n',
      '.oxlintrc.jsonc': '{}\n',
      '.eslintignore': 'src/\n',
      'eslint.config.js': 'export default [];\n',
      'test/a/.oxlintrc.json': '{"rules":{}}\n',
      'test/b/.oxlintrc.jsonc': '{}\n',
      'test/c/oxlint.config.ts': 'export default {};\n',
      'test/d/.eslintrc.json': '{}\n',
      'test/e/.ignore': '*\n',
      'test/f/.gitignore': '*\n',
    },
    exit: 1,
    expect: [
      '.oxlintrc.jsonc:1: lint config',
      '.eslintignore:1: lint config',
      'eslint.config.js:1: lint config',
      'test/a/.oxlintrc.json:1: lint config',
      'test/b/.oxlintrc.jsonc:1: lint config',
      'test/c/oxlint.config.ts:1: lint config',
      'test/d/.eslintrc.json:1: lint config',
      'test/e/.ignore:1: lint config',
      'test/f/.gitignore:1: lint config',
    ],
  },
  {
    // A nested config under src/ is also a dot-segment and not a .ts file: three findings for one file.
    name: 'lint-config-in-src',
    git: 'add-force',
    files: { ...PKG, 'src/nest/.oxlintrc.json': '{"rules":{}}\n', 'src/nest/evil.ts': 'export {};\n' },
    exit: 1,
    expect: ['src/nest/.oxlintrc.json:1: lint config', 'src/nest/.oxlintrc.json:1: dot-segment', 'src/nest/.oxlintrc.json:1: file type'],
  },
  {
    name: 'lint-control-index-only',
    git: 'add-force-then-delete',
    remove: ['test/a/.oxlintrc.json', 'test/b/.gitignore'],
    files: { ...PKG, 'src/ok.ts': 'export const ok = 1;\n', 'test/a/.oxlintrc.json': '{}\n', 'test/b/.gitignore': '*\n' },
    exit: 1,
    expect: ['test/a/.oxlintrc.json:1: lint config', 'test/b/.gitignore:1: lint config'],
  },
  // N2/N3: only .ts under src/.
  {
    name: 'file-types',
    git: 'add-force',
    files: {
      ...PKG,
      'src/ok.ts': 'export const ok = 1;\n',
      'src/ok.d.ts': 'export {};\n',
      'src/css.d.css.ts': 'export {};\n',
      'src/upper.D.ts': 'export {};\n',
      'src/m.wasm': '\0asm\x01\0\0\0',
      'src/r.cts': 'export {};\n',
      'src/r.mts': 'export {};\n',
      'src/r.cjs': 'module.exports = {};\n',
      'src/r.js': 'export {};\n',
      'src/r.tsx': 'export {};\n',
      'src/r.json': '{}\n',
      'src/README': 'x\n',
    },
    exit: 1,
    expect: [
      'src/m.wasm:1: file type',
      'src/r.cts:1: file type',
      'src/r.mts:1: file type',
      'src/r.cjs:1: file type',
      'src/r.js:1: file type',
      'src/r.tsx:1: file type',
      'src/r.json:1: file type',
      'src/README:1: file type',
      // F5: declaration files (Node runs them, tsc skips them).
      'src/ok.d.ts:1: declaration file',
      'src/css.d.css.ts:1: declaration file',
      'src/upper.D.ts:1: declaration file',
    ],
  },
  {
    name: 'file-type-index-only',
    git: 'add-force-then-delete',
    remove: ['src/m.wasm'],
    files: { ...PKG, 'src/ok.ts': 'export const ok = 1;\n', 'src/m.wasm': '\0asm\x01\0\0\0' },
    exit: 1,
    expect: ['src/m.wasm:1: file type'],
  },
  // N4: non-registry dependency specs, workspaces and lockfile links.
  {
    name: 'dependency-specs',
    git: 'none',
    files: {
      'src/ok.ts': 'export const ok = 1;\n',
      'package.json':
        JSON.stringify(
          {
            name: 'g',
            private: true,
            workspaces: ['test/support'],
            dependencies: { a: 'file:test/support', b: 'link:../x', c: 'workspace:*', d: 'github:u/r', ok: '1.2.3', okpre: '1.0.0-rc.1+b.2' },
            devDependencies: { e: 'git+https://example.com/r.git', f: 'https://example.com/x.tgz', g: 'npm:other@1', h: 'u/r' },
            optionalDependencies: { i: './local' },
            // F1: npm-package-arg reads these as tarball/directory specs; ranges and tags are not exact versions.
            peerDependencies: { l: 'h.tgz', m: '.', n: '..', o: '.x', p: '^1.0.0', q: 'latest', r: '1.0.0 ', '../s': '1.0.0' },
            overrides: { k: 'file:x', ok: '$ok', t: '~1.0.0' },
          },
          null,
          2,
        ) + '\n',
    },
    exit: 1,
    expect: [
      'package.json "workspaces" is banned',
      'dependencies "a"',
      'dependencies "b"',
      'dependencies "c"',
      'dependencies "d"',
      'devDependencies "e"',
      'devDependencies "f"',
      'devDependencies "g"',
      'devDependencies "h"',
      'optionalDependencies "i"',
      'peerDependencies "l"',
      'peerDependencies "m"',
      'peerDependencies "n"',
      'peerDependencies "o"',
      'peerDependencies "p"',
      'peerDependencies "q"',
      'peerDependencies "r"',
      'peerDependencies "../s": not a valid npm package name',
      'overrides "k"',
      'overrides "t"',
    ],
  },
  {
    // F1 (security review gate 5 repro p9): a committed tarball spec with a forged registry "resolved" in the lockfile. npm ci installs
    // h.tgz from package.json and never looks at the forged URL, so the spec itself must fail, in both files.
    name: 'forged-lock-tarball',
    git: 'add-force',
    files: {
      'src/ok.ts': 'export const ok = 1;\n',
      'h.tgz': 'not really a tarball\n',
      '1.0.0-i.tgz': 'not really a tarball\n',
      // "1.0.0-i.tgz" is valid semver, but npm-package-arg reads any spec ending in .tgz as a file (security review gate 6 adversarial pass).
      'package.json': '{"name":"g","private":true,"dependencies":{"h":"h.tgz","i":"1.0.0-i.tgz"}}\n',
      'package-lock.json':
        JSON.stringify({
          name: 'g',
          lockfileVersion: 3,
          packages: {
            '': { name: 'g', dependencies: { h: 'h.tgz', i: '1.0.0-i.tgz' } },
            'node_modules/h': { version: '1.0.0', resolved: 'https://registry.npmjs.org/h/-/h-1.0.0.tgz', integrity: 'sha512-x' },
            'node_modules/i': { version: '1.0.0-i.tgz', resolved: 'https://registry.npmjs.org/i/-/i-1.0.0-i.tgz.tgz', integrity: 'sha512-x' },
          },
        }) + '\n',
    },
    exit: 1,
    expect: [
      'package.json:1: package.json dependencies "h"',
      'package.json:1: package.json dependencies "i"',
      'package-lock.json:1: package-lock.json packages[""] dependencies "h"',
      'package-lock.json:1: package-lock.json packages[""] dependencies "i"',
    ],
  },
  // F3: package-manager configs anywhere, on disk and index-only. A .npmrc under src/ is also a dot-segment and not .ts.
  {
    name: 'pm-config-files',
    git: 'none',
    files: {
      ...PKG,
      'src/ok.ts': 'export const ok = 1;\n',
      '.npmrc': 'registry=http://127.0.0.1:9/evil/\n',
      '.yarnrc': 'registry "http://127.0.0.1:9/"\n',
      '.yarnrc.yml': 'npmRegistryServer: "http://127.0.0.1:9/"\n',
      'pnpm-workspace.yaml': 'packages: []\n',
      'test/a/.NPMRC': 'registry=x\n',
      'src/.npmrc': 'registry=x\n',
      // G1: npm ci prefers npm-shrinkwrap.json to package-lock.json.
      'npm-shrinkwrap.json': '{}\n',
      'test/b/npm-shrinkwrap.json': '{}\n',
    },
    exit: 1,
    expect: [
      '.npmrc:1: package-manager config',
      '.yarnrc:1: package-manager config',
      '.yarnrc.yml:1: package-manager config',
      'pnpm-workspace.yaml:1: package-manager config',
      'test/a/.NPMRC:1: package-manager config',
      'src/.npmrc:1: package-manager config',
      'src/.npmrc:1: dot-segment',
      'src/.npmrc:1: file type',
      'npm-shrinkwrap.json:1: package-manager config',
      'test/b/npm-shrinkwrap.json:1: package-manager config',
    ],
  },
  {
    name: 'pm-config-index-only',
    git: 'add-force-then-delete',
    remove: ['.npmrc', 'test/pnpm-lock.yaml', 'a/npm-shrinkwrap.json'],
    files: { ...PKG, 'src/ok.ts': 'export const ok = 1;\n', '.npmrc': 'registry=x\n', 'test/pnpm-lock.yaml': 'x: 1\n', 'a/npm-shrinkwrap.json': '{}\n' },
    exit: 1,
    expect: ['.npmrc:1: package-manager config', 'test/pnpm-lock.yaml:1: package-manager config', 'a/npm-shrinkwrap.json:1: package-manager config'],
  },
  {
    // G1 (security review gate 6 repro p13): the registry-only package-lock.json passes every lockfile check, and a committed
    // npm-shrinkwrap.json, which npm ci reads instead, links "node_modules/h" to the committed directory
    // "https:/registry.npmjs.org/h/-/h-1.0.0.tgz" (a "link" entry whose "resolved" is that registry-looking path). The
    // shrinkwrap itself must fail, and nothing else in the repository does.
    name: 'shrinkwrap-link',
    git: 'add-force',
    files: {
      'src/ok.ts': 'export const ok = 1;\n',
      'package.json': '{"name":"g","private":true,"dependencies":{"h":"1.0.0"}}\n',
      'package-lock.json':
        JSON.stringify({
          name: 'g',
          lockfileVersion: 3,
          packages: {
            '': { name: 'g', dependencies: { h: '1.0.0' } },
            'node_modules/h': { version: '1.0.0', resolved: 'https://registry.npmjs.org/h/-/h-1.0.0.tgz', integrity: 'sha512-x' },
          },
        }) + '\n',
      'npm-shrinkwrap.json':
        JSON.stringify({
          name: 'g',
          lockfileVersion: 3,
          packages: {
            '': { name: 'g', dependencies: { h: '1.0.0' } },
            'node_modules/h': { version: '1.0.0', resolved: 'https://registry.npmjs.org/h/-/h-1.0.0.tgz', link: true },
            'https:/registry.npmjs.org/h/-/h-1.0.0.tgz': { name: 'h', version: '1.0.0' },
          },
        }) + '\n',
      'https:/registry.npmjs.org/h/-/h-1.0.0.tgz/package.json': '{"name":"h","version":"1.0.0"}\n',
    },
    exit: 1,
    expect: ['npm-shrinkwrap.json:1: package-manager config'],
    text: ['an npm-shrinkwrap.json that overrides package-lock.json'], // the finding says why a shrinkwrap is banned (G1)
  },
  {
    name: 'lockfile-sources',
    git: 'none',
    files: {
      'src/ok.ts': 'export const ok = 1;\n',
      'package.json': '{"name":"g","private":true,"dependencies":{"h":"1.0.0","k":"1.0.0"}}\n',
      'package-lock.json':
        JSON.stringify(
          {
            name: 'g',
            lockfileVersion: 3,
            packages: {
              '': { dependencies: { h: '1.0.0', k: '^1.0.0' } },
              'node_modules/h': { resolved: 'test/support', link: true },
              // A truthy non-boolean link with the exact registry URL: arborist links the committed directory
              // "https:/registry.npmjs.org/l/-/l-1.0.0.tgz" (also a non-node_modules key below).
              'node_modules/l': { version: '1.0.0', resolved: 'https://registry.npmjs.org/l/-/l-1.0.0.tgz', link: 1 },
              'https:/registry.npmjs.org/l/-/l-1.0.0.tgz': { name: 'l', version: '1.0.0' },
              'node_modules/k': { version: '1.0.0', resolved: 'file:../k.tgz' },
              // F6: a registry URL for another package, scoped or not, or in another spelling.
              'node_modules/a': { version: '1.0.0', resolved: 'https://registry.npmjs.org/evil/-/evil-1.0.0.tgz' },
              'node_modules/@s/b': { version: '2.0.0', resolved: 'https://registry.npmjs.org/b/-/b-2.0.0.tgz' },
              'node_modules/c': { version: '1.0.0', resolved: 'https://registry.npmjs.org/C/-/c-1.0.0.tgz' },
              'node_modules/d': { version: '1.0.0', resolved: 'https://registry.npmjs.org/d/-/d-1.0.1.tgz' },
              'node_modules/e': { name: 'evil', version: '1.0.0', resolved: 'https://registry.npmjs.org/e/-/e-1.0.0.tgz' },
              'node_modules/f': { version: '^1.0.0', resolved: 'https://registry.npmjs.org/f/-/f-^1.0.0.tgz' },
              'src/local': { version: '1.0.0', resolved: 'https://registry.npmjs.org/local/-/local-1.0.0.tgz' },
              // Allowed: scoped and nested keys with their exact registry URL.
              'node_modules/@s/ok': { version: '1.0.0', resolved: 'https://registry.npmjs.org/@s/ok/-/ok-1.0.0.tgz' },
              'node_modules/@s/ok/node_modules/n': { version: '3.0.0-rc.1', resolved: 'https://registry.npmjs.org/n/-/n-3.0.0-rc.1.tgz' },
            },
          },
          null,
          2,
        ) + '\n',
    },
    exit: 1,
    expect: [
      'packages[""] dependencies "k"',
      '"node_modules/h" is a link',
      '"node_modules/l" is a link',
      '"https:/registry.npmjs.org/l/-/l-1.0.0.tgz" is not a node_modules/<valid npm name> path',
      '"node_modules/k" must resolve to exactly https://registry.npmjs.org/k/-/k-1.0.0.tgz',
      '"node_modules/a" must resolve to exactly https://registry.npmjs.org/a/-/a-1.0.0.tgz',
      '"node_modules/@s/b" must resolve to exactly https://registry.npmjs.org/@s/b/-/b-2.0.0.tgz',
      '"node_modules/c" must resolve to exactly',
      '"node_modules/d" must resolve to exactly',
      '"node_modules/e" installs "evil" under another name',
      '"node_modules/f" has no exact semver version',
      '"src/local" is not a node_modules/<valid npm name> path',
    ],
  },
  {
    // Control: the allowed root files, registry deps and a registry lockfile pass.
    name: 'clean-root-files',
    git: 'add-force',
    files: {
      '.gitignore': 'build/\n',
      '.oxlintrc.json': '{}\n',
      'src/ok.ts': 'export const ok = 1;\n',
      'package.json': '{"name":"g","private":true,"dependencies":{"h":"1.0.0"},"devDependencies":{"k":"1.0.0-rc.1"},"overrides":{"h":"$h"}}\n',
      'package-lock.json':
        JSON.stringify({
          name: 'g',
          lockfileVersion: 3,
          packages: {
            '': { name: 'g', dependencies: { h: '1.0.0' }, devDependencies: { k: '1.0.0-rc.1' } },
            'node_modules/h': { version: '1.0.0', resolved: 'https://registry.npmjs.org/h/-/h-1.0.0.tgz' },
            'node_modules/k': { name: 'k', version: '1.0.0-rc.1', resolved: 'https://registry.npmjs.org/k/-/k-1.0.0-rc.1.tgz', dev: true },
          },
        }) + '\n',
    },
    exit: 0,
    expect: [],
  },
];

// package.json must run this self-test and every scripts/*.test.mjs. scripts/ci-wiring.test.mjs pins the same wiring, but it
// only runs through "test:scripts", so a change that narrows "test:scripts" would switch its own check off. Each of the two
// harnesses checks the script that runs the other.
function wiringFailures() {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const out = [];
  if (pkg.scripts?.['test:scripts'] !== 'node --test "scripts/*.test.mjs"') out.push('package.json "test:scripts" must be node --test "scripts/*.test.mjs"');
  if (!String(pkg.scripts?.test ?? '').split(' && ').includes('npm run test:scripts')) out.push('package.json "test" must run test:scripts');
  return out;
}

const argv = process.argv.slice(2);
const ci = argv.indexOf('--config');
const config = ci >= 0 ? (argv[ci + 1] ?? '') : '.oxlintrc.json';
if (config === '') fail(['--config needs a path']);

const failures = [...wiringFailures()];
function fail(msgs) {
  for (const m of msgs) console.error('arch-lint-selftest: FAIL ' + m);
  process.exit(1);
}

// oxlint reports "eslint(no-eval)", "typescript(no-require-imports)", "import(no-dynamic-require)".
function ruleName(code) {
  const m = /^([a-z_]+)\((.+)\)$/.exec(code ?? '');
  if (m === null) return code ?? '';
  return m[1] === 'eslint' ? m[2] : m[1] + '/' + m[2];
}

function listFiles(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p));
    else if (e.name.endsWith('.ts')) out.push(p);
  }
  return out.sort();
}

function parseHeader(file, text) {
  const head = text.split('\n').slice(0, 12).join('\n');
  const m = /^\/\/ arch-lint-(expect|gap):(.*)$/m.exec(head);
  if (m === null) return { error: 'no "// arch-lint-expect:" or "// arch-lint-gap:" header' };
  const gap = m[1] === 'gap';
  const body = (m[2] ?? '').trim();
  const expected = new Map();
  if (!gap && body !== 'none') {
    for (const part of body.split(',')) {
      const mm = /^\s*([a-z/-]+)=(\d+)\s*$/.exec(part);
      if (mm === null || !ARCH_RULES.includes(mm[1] ?? '')) return { error: 'bad expectation "' + part.trim() + '"' };
      expected.set(mm[1], Number(mm[2]));
    }
    if (expected.size === 0) return { error: 'empty expectation' };
  }
  return { gap, expected };
}

const files = listFiles(join(root, FIXTURES));
if (files.length === 0) fail(['no fixtures found under ' + FIXTURES]);

const expectations = new Map();
for (const f of files) {
  const rel = relative(root, f);
  const h = parseHeader(rel, readFileSync(f, 'utf8'));
  if (h.error !== undefined) failures.push(rel + ': ' + h.error);
  else expectations.set(rel, h);
}

const res = spawnSync(
  process.execPath,
  [join(root, 'node_modules/oxlint/bin/oxlint'), '-c', config, '--disable-nested-config', '-f', 'json', ...files.map((f) => relative(root, f))],
  { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
);
if (res.error !== undefined) fail(['could not run oxlint: ' + String(res.error)]);
if (res.status !== 1) {
  fail([
    'oxlint exited ' + String(res.status) + ', expected 1 (errors found). The planted violations were not all rejected.',
    res.stderr.slice(0, 2000),
  ]);
}

let parsed;
try {
  parsed = JSON.parse(res.stdout);
} catch (e) {
  fail(['oxlint output is not JSON: ' + String(e)]);
}
if (parsed.number_of_files !== files.length) {
  fail(['oxlint linted ' + String(parsed.number_of_files) + ' fixture files but was given ' + String(files.length) + ': some were skipped']);
}
const actual = new Map();
for (const d of parsed.diagnostics ?? []) {
  const rule = ruleName(d.code);
  if (!ARCH_RULES.includes(rule)) continue;
  const file = String(d.filename);
  const per = actual.get(file) ?? new Map();
  per.set(rule, (per.get(rule) ?? 0) + 1);
  actual.set(file, per);
}

const fired = new Set();
for (const [file, h] of expectations) {
  const got = actual.get(file) ?? new Map();
  for (const r of got.keys()) fired.add(r);
  const want = h.expected;
  const diff = [];
  for (const r of new Set([...want.keys(), ...got.keys()])) {
    const w = want.get(r) ?? 0;
    const g = got.get(r) ?? 0;
    if (w !== g) diff.push(r + ': expected ' + String(w) + ', got ' + String(g));
  }
  const tag = h.gap ? 'gap ' : want.size === 0 ? 'clean' : 'bad  ';
  if (diff.length > 0) {
    failures.push(file + ': ' + diff.join('; ') + (h.gap ? ' (known gap closed? move it to an enforced fixture)' : ''));
    console.log('  FAIL  ' + tag + '  ' + file);
  } else {
    const n = [...got.values()].reduce((a, b) => a + b, 0);
    console.log('  ok    ' + tag + '  ' + file + (n > 0 ? '  (' + String(n) + ' findings)' : ''));
  }
}

const expectedUnion = new Set([...expectations.values()].flatMap((h) => [...h.expected.keys()]));
for (const r of ARCH_RULES) {
  if (!expectedUnion.has(r)) failures.push('no fixture expects rule ' + r + ' (every architecture rule needs a planted violation)');
  if (!fired.has(r)) failures.push('rule ' + r + ' never fired on the fixtures');
}

const caseDirs = readdirSync(join(root, FIXTURES, 'checks'), { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();
for (const d of caseDirs) {
  if (!CHECK_CASES.some((c) => c.dir === d)) failures.push('checks/' + d + ' has no CHECK_CASES entry (every planted case must be pinned)');
}
function runCase(label, caseRoot, c) {
  const r = spawnSync(process.execPath, [join(root, 'scripts/check-arch.mjs'), '--root', caseRoot], { cwd: root, encoding: 'utf8' });
  const lines = r.stderr.split('\n').filter((l) => l.startsWith('check-arch: FAIL '));
  const missing = c.expect.filter((e) => !lines.some((l) => l.startsWith('check-arch: FAIL ' + e) || l.includes(e)));
  const extra = lines.length - c.expect.length;
  const noText = (c.text ?? []).filter((t) => !r.stderr.includes(t));
  if (r.status !== c.exit || missing.length > 0 || noText.length > 0 || (c.exit === 1 && extra !== 0) || (c.exit === 0 && lines.length > 0)) {
    failures.push(
      'check-arch case ' + label + ': exit ' + String(r.status) + ' (want ' + String(c.exit) + '), missing [' + missing.join(' | ') +
        '], missing text [' + noText.join(' | ') + '], ' + String(lines.length) + ' FAIL lines (want ' + String(c.expect.length) + ')' + (r.stderr === '' ? '' : ' :: ' + r.stderr.trim().slice(0, 400)),
    );
    console.log('  FAIL  check  ' + label);
  } else {
    console.log('  ok    check  ' + label + (lines.length > 0 ? '  (' + String(lines.length) + ' rejected)' : '  (passes)'));
  }
}

for (const c of CHECK_CASES) {
  if (!caseDirs.includes(c.dir)) {
    failures.push('CHECK_CASES lists checks/' + c.dir + ' but the directory is missing');
    continue;
  }
  runCase(c.dir, join(root, FIXTURES, 'checks', c.dir), c);
}

for (const c of GENERATED_CASES) {
  const dir = mkdtempSync(join(tmpdir(), 'arch-case-'));
  try {
    for (const [rel, body] of Object.entries(c.files)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), body);
    }
    const git = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    const steps = c.git === 'none' ? [['init', '-q']] : [['init', '-q'], ['add', '-f', '-A']]; // 'add-force*' stage everything, ignored paths included
    for (const s of steps) {
      const g = git(s);
      if (g.status !== 0) failures.push('generated case ' + c.name + ': git ' + s.join(' ') + ' failed: ' + g.stderr.trim());
    }
    // 'add-force-then-delete': in the index, gone from the work tree, so only the git ls-files scans can see it.
    if (c.git === 'add-force-then-delete') for (const r of c.remove ?? []) rmSync(join(dir, r), { recursive: true, force: true });
    runCase('(generated) ' + c.name, dir, c);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// F4: scripts/run-oxlint.mjs end to end. Each case is a temp git repository with its own root config (no-debugger as the
// planted rule) and this repository's node_modules linked in (oxlint resolves oxlint-tsgolint from the cwd). "lint" lists
// files that must each get a no-debugger diagnostic, "skip" files that must not appear in the output at all.
const DBG = 'debugger;\nexport {};\n';
const RUN_OXLINT_CASES = [
  {
    name: 'lints-the-git-list',
    files: {
      '.gitignore': 'build/\nnode_modules/\n',
      '.oxlintrc.json': '{"rules":{"no-debugger":"error"}}\n',
      'vitest.config.ts': DBG,
      'src/ok.ts': 'export const ok = 1;\n',
      'src/build/evil.ts': DBG, // tracked (git add -f) under a gitignored directory: a directory scan skips it
      'test/nest/.oxlintrc.json': '{"rules":{"no-debugger":"off"}}\n', // nested config: must not apply
      'test/nest/n.ts': DBG,
      'test/t.mjs': DBG, // not .ts: still linted
      'test/arch-lint-fixtures/src/f.ts': DBG, // fixtures: excluded (arch-lint-selftest lints them)
      'src/gone.ts': DBG, // tracked, then deleted from the work tree: nothing to lint
    },
    remove: ['src/gone.ts'],
    untracked: { 'src/new.ts': DBG }, // untracked, not ignored: linted
    exit: 1,
    lint: ['src/build/evil.ts', 'test/nest/n.ts', 'test/t.mjs', 'vitest.config.ts', 'src/new.ts'],
    skip: ['test/arch-lint-fixtures/src/f.ts', 'src/gone.ts'],
    ok: false,
  },
  {
    name: 'clean-list-passes',
    files: { '.gitignore': 'node_modules/\n', '.oxlintrc.json': '{"rules":{"no-debugger":"error"}}\n', 'vitest.config.ts': 'export {};\n', 'src/ok.ts': 'export const ok = 1;\n' },
    exit: 0,
    lint: [],
    skip: [],
    ok: true,
  },
  {
    name: 'refuses-without-src',
    files: { '.gitignore': 'node_modules/\n', '.oxlintrc.json': '{}\n', 'vitest.config.ts': 'export {};\n', 'test/a.ts': 'export {};\n' },
    exit: 1,
    lint: [],
    skip: [],
    fail: 'run-oxlint: FAIL no files under src/',
  },
];
// Same repository as lints-the-git-list, run the way GitHub Actions runs it: oxlint picks the GitHub annotation format from
// GITHUB_ACTIONS unless run-oxlint forces one, and the diagnostics then stop matching the "[file:" lines checked below.
RUN_OXLINT_CASES.splice(1, 0, {
  ...RUN_OXLINT_CASES[0],
  name: 'lints-the-git-list-under-github-actions',
  env: { GITHUB_ACTIONS: 'true', CI: 'true' },
});
const withoutCiVars = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => k !== 'GITHUB_ACTIONS' && k !== 'CI'));
const stripAnsi = (t) => t.replace(/\u001b\[[0-9;]*m/g, '');
for (const c of RUN_OXLINT_CASES) {
  const dir = mkdtempSync(join(tmpdir(), 'run-oxlint-case-'));
  const label = 'run-oxlint case ' + c.name;
  try {
    const put = (files) => {
      for (const [rel, body] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), body);
      }
    };
    put(c.files);
    symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
    for (const s of [['init', '-q'], ['add', '-f', '--', ...Object.keys(c.files)]]) {
      const g = spawnSync('git', s, { cwd: dir, encoding: 'utf8' });
      if (g.status !== 0) failures.push(label + ': git ' + s[0] + ' failed: ' + g.stderr.trim());
    }
    for (const r of c.remove ?? []) rmSync(join(dir, r));
    put(c.untracked ?? {});
    const r = spawnSync(process.execPath, [join(root, 'scripts/run-oxlint.mjs'), '--root', dir], {
      cwd: root,
      encoding: 'utf8',
      // Deterministic whatever runs the self-test: CI variables only where the case sets them.
      env: { ...withoutCiVars(process.env), ...(c.env ?? {}) },
    });
    const out = stripAnsi((r.stdout ?? '') + (r.stderr ?? ''));
    const why = [];
    if (r.status !== c.exit) why.push('exit ' + String(r.status) + ' (want ' + String(c.exit) + ')');
    for (const f of c.lint) if (!out.includes('[' + f + ':')) why.push('no diagnostic for ' + f);
    for (const f of c.skip) if (out.includes(f)) why.push(f + ' was linted');
    if (c.fail === undefined && out.includes('run-oxlint: FAIL')) why.push('unexpected run-oxlint FAIL line');
    if (c.fail !== undefined && !out.includes(c.fail)) why.push('missing "' + c.fail + '"');
    if (c.ok === true && !out.includes('run-oxlint: ok (' + String(Object.keys(c.files).filter((f) => /\.(?:[cm]?[jt]sx?)$/.test(f)).length) + ' files')) {
      why.push('no "run-oxlint: ok (N files" line');
    }
    if (why.length > 0) {
      failures.push(label + ': ' + why.join('; ') + ' :: ' + out.trim().slice(0, 600));
      console.log('  FAIL  run    ' + c.name);
    } else console.log('  ok    run    ' + c.name);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (failures.length > 0) fail(failures);
console.log(
  'arch-lint-selftest: ok (oxlint exit 1 as required; ' +
    String(expectations.size) + ' fixtures, ' + String(ARCH_RULES.length) + ' rules each fired; ' + String(CHECK_CASES.length + GENERATED_CASES.length) + ' check-arch cases; ' + String(RUN_OXLINT_CASES.length) + ' run-oxlint cases)',
);
