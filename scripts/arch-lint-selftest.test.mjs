// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Tests for scripts/arch-lint-selftest.mjs itself (security review gate 6 G2). The self-test is part of "npm run lint" and the only
// guard of several rules (.yarnrc/pnpm part of PM_CONFIG_FILE, the .d. rule, the plugin's inside() and paren checks), so a
// self-test that nothing tests can be gutted together with the rule it guards.
//   - the real run pins the summary line (fixtures, rules, check-arch cases, run-oxlint cases) and every per-case "ok" line;
//   - every other run is a negative run on a temp copy of the repository's scripts and fixtures with one thing broken (a
//     weakened --config, a narrowed "test:scripts", a check-arch or run-oxlint that misses a finding, a planted fixture
//     the self-test must reject) and must exit 1 with the matching FAIL line. Each of those pins one check of the
//     self-test that a clean run never exercises.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SUMMARY =
  'arch-lint-selftest: ok (oxlint exit 1 as required; 45 fixtures, 10 rules each fired; 32 check-arch cases; 4 run-oxlint cases)';

// The per-case "ok" lines of a clean run (text after the "  ok    " prefix), in print order. A new fixture or case changes
// the summary and these lists on purpose: update them together with the count above.
const FIXTURE_LINES = [
  'clean  test/arch-lint-fixtures/checks/clean/src/ok.ts',
  'gap   test/arch-lint-fixtures/checks/disable-directive/src/x.ts',
  'clean  test/arch-lint-fixtures/checks/nested-package-json/src/ok.ts',
  'clean  test/arch-lint-fixtures/src/engine/clean.ts',
  'bad    test/arch-lint-fixtures/src/engine/dot-segments.ts  (10 findings)',
  'bad    test/arch-lint-fixtures/src/engine/violations.ts  (41 findings)',
  'bad    test/arch-lint-fixtures/src/engine/zone-bans.ts  (23 findings)',
  'clean  test/arch-lint-fixtures/src/misc/allowed-forms.ts',
  'bad    test/arch-lint-fixtures/src/misc/bypass-ban.ts  (14 findings)',
  'bad    test/arch-lint-fixtures/src/misc/comment-tricks.ts  (14 findings)',
  'bad    test/arch-lint-fixtures/src/misc/data-url-ban.ts  (14 findings)',
  'gap   test/arch-lint-fixtures/src/misc/disable-directive-gap.ts',
  'bad    test/arch-lint-fixtures/src/misc/dot-segments.ts  (19 findings)',
  'bad    test/arch-lint-fixtures/src/misc/executor-import.ts  (4 findings)',
  'bad    test/arch-lint-fixtures/src/misc/global-ban.ts  (7 findings)',
  'bad    test/arch-lint-fixtures/src/misc/hash-alias-ban.ts  (8 findings)',
  'gap   test/arch-lint-fixtures/src/misc/known-gaps.ts',
  'bad    test/arch-lint-fixtures/src/misc/long-specifier.ts  (4 findings)',
  'bad    test/arch-lint-fixtures/src/misc/native-ban.ts  (6 findings)',
  'bad    test/arch-lint-fixtures/src/misc/net-builtins-ban.ts  (22 findings)',
  'bad    test/arch-lint-fixtures/src/misc/net-import-ban.ts  (22 findings)',
  'bad    test/arch-lint-fixtures/src/misc/node-test-ban.ts  (1 findings)',
  'bad    test/arch-lint-fixtures/src/misc/paren-import.ts  (7 findings)',
  'bad    test/arch-lint-fixtures/src/misc/percent-path-ban.ts  (8 findings)',
  'bad    test/arch-lint-fixtures/src/misc/process-ban.ts  (3 findings)',
  'bad    test/arch-lint-fixtures/src/misc/relative-escape.ts  (6 findings)',
  'bad    test/arch-lint-fixtures/src/misc/repl-ban.ts  (2 findings)',
  'bad    test/arch-lint-fixtures/src/misc/self-name.ts  (6 findings)',
  'bad    test/arch-lint-fixtures/src/misc/sibling-prefix.ts  (4 findings)',
  'bad    test/arch-lint-fixtures/src/misc/specifier-forms.ts  (12 findings)',
  'bad    test/arch-lint-fixtures/src/misc/sqlite-ban.ts  (2 findings)',
  'bad    test/arch-lint-fixtures/src/misc/template-import.ts  (2 findings)',
  'bad    test/arch-lint-fixtures/src/misc/test-laundering.ts  (50 findings)',
  'bad    test/arch-lint-fixtures/src/misc/url-normalisation.ts  (30 findings)',
  'bad    test/arch-lint-fixtures/src/misc/vm-ban.ts  (6 findings)',
  'clean  test/arch-lint-fixtures/src/net/allowed.ts',
  'bad    test/arch-lint-fixtures/src/net/dot-segments.ts  (10 findings)',
  'bad    test/arch-lint-fixtures/src/net/process-ban.ts  (3 findings)',
  'bad    test/arch-lint-fixtures/src/net/still-bans.ts  (15 findings)',
  'bad    test/arch-lint-fixtures/src/net/zone-bans.ts  (23 findings)',
  'clean  test/arch-lint-fixtures/src/toolpath/allowed.ts',
  'bad    test/arch-lint-fixtures/src/toolpath/dot-segments.ts  (10 findings)',
  'bad    test/arch-lint-fixtures/src/toolpath/process-ban.ts  (3 findings)',
  'bad    test/arch-lint-fixtures/src/toolpath/still-bans.ts  (33 findings)',
  'bad    test/arch-lint-fixtures/src/toolpath/zone-bans.ts  (23 findings)',
];

const CHECK_LINES = [
  'check  clean  (passes)',
  'check  tsconfig-paths  (1 rejected)',
  'check  tsconfig-baseurl  (1 rejected)',
  'check  tsconfig-rootdirs  (1 rejected)',
  'check  tsconfig-extends  (1 rejected)',
  'check  tsconfig-escaped-key  (1 rejected)',
  'check  tsconfig-jsonc  (1 rejected)',
  'check  tsconfig-broken  (1 rejected)',
  'check  package-imports  (1 rejected)',
  'check  exports-self-reference  (1 rejected)',
  'check  nested-package-json  (1 rejected)',
  'check  disable-directive  (5 rejected)',
  'check  disable-directive-ext  (5 rejected)',
  'check  (generated) node-modules-tracked  (1 rejected)',
  'check  (generated) node-modules-untracked  (1 rejected)',
  'check  (generated) node-modules-index-only  (1 rejected)',
  'check  (generated) no-node-modules  (passes)',
  'check  (generated) ignored-tracked  (1 rejected)',
  'check  (generated) ignored-untracked  (1 rejected)',
  'check  (generated) dot-segment  (2 rejected)',
  'check  (generated) lint-control-files  (9 rejected)',
  'check  (generated) lint-config-in-src  (3 rejected)',
  'check  (generated) lint-control-index-only  (2 rejected)',
  'check  (generated) file-types  (11 rejected)',
  'check  (generated) file-type-index-only  (1 rejected)',
  'check  (generated) dependency-specs  (20 rejected)',
  'check  (generated) forged-lock-tarball  (4 rejected)',
  'check  (generated) pm-config-files  (10 rejected)',
  'check  (generated) pm-config-index-only  (3 rejected)',
  'check  (generated) shrinkwrap-link  (1 rejected)',
  'check  (generated) lockfile-sources  (12 rejected)',
  'check  (generated) clean-root-files  (passes)',
];

const RUN_LINES = [
  'run    lints-the-git-list',
  'run    lints-the-git-list-under-github-actions',
  'run    clean-list-passes',
  'run    refuses-without-src',
];

const dirs = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function run(cwdRoot, args = [], env = process.env) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [join(cwdRoot, 'scripts/arch-lint-selftest.mjs'), ...args], { cwd: cwdRoot, env });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += String(d)));
    p.stderr.on('data', (d) => (err += String(d)));
    p.on('close', (status) => resolve({ status, out, err }));
  });
}

// A temp repository root with this repository's self-test, scripts (not the tests), config, fixtures and node_modules.
function mirror() {
  const dir = mkdtempSync(join(tmpdir(), 'selftest-mirror-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'scripts'));
  for (const f of readdirSync(join(root, 'scripts'))) if (f.endsWith('.mjs') && !f.endsWith('.test.mjs')) copyFileSync(join(root, 'scripts', f), join(dir, 'scripts', f));
  for (const f of ['package.json', 'tsconfig.json', '.oxlintrc.json']) copyFileSync(join(root, f), join(dir, f));
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
  cpSync(join(root, 'test/arch-lint-fixtures'), join(dir, 'test/arch-lint-fixtures'), { recursive: true });
  return dir;
}

// The check-arch cases ask git about the fixture directories, so the mirror must be a repository, like the real one.
// Called after the broken thing is in place, so the index and the work tree agree.
function seal(dir) {
  for (const args of [['init', '-q'], ['add', '-f', '-A']]) {
    const g = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    assert.equal(g.status, 0, g.stderr);
  }
}

// Replace exactly one occurrence of `from` in dir/rel (the edit must apply, or the test would pass for the wrong reason).
function edit(dir, rel, from, to) {
  const p = join(dir, rel);
  const text = readFileSync(p, 'utf8');
  assert.equal(text.split(from).length - 1, 1, rel + ': expected exactly one occurrence of ' + JSON.stringify(from));
  writeFileSync(p, text.replace(from, () => to));
}

// A copy of .oxlintrc.json inside the mirror (config-relative paths keep working), plugin path made absolute.
function configCopy(dir, change = (cfg) => cfg) {
  const cfg = JSON.parse(readFileSync(join(dir, '.oxlintrc.json'), 'utf8'));
  const plugin = cfg.jsPlugins[0];
  plugin.specifier = join(dir, plugin.specifier);
  writeFileSync(join(dir, 'weak.oxlintrc.json'), JSON.stringify(change(cfg), null, 2) + '\n');
  return join(dir, 'weak.oxlintrc.json');
}

// Every "regex" and "zeryth/arch-imports" in the config, wherever it sits.
function walkConfig(node, fn) {
  if (Array.isArray(node)) for (const v of node) walkConfig(v, fn);
  else if (node !== null && typeof node === 'object') {
    fn(node);
    for (const v of Object.values(node)) walkConfig(v, fn);
  }
}

// Every .ts file under dir, recursively.
function tsFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tsFiles(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
}

function okLines(out) {
  return out.split('\n').filter((l) => l.startsWith('  ok    ')).map((l) => l.slice(8));
}

const cfgArg = (dir, change) => ['--config', configCopy(dir, change)];

test('a clean run exits 0 and pins the summary counts and every per-case ok line', async () => {
  const r = await run(root);
  assert.equal(r.status, 0, r.out + r.err);
  assert.equal(r.err, '');
  assert.equal(r.out.split('\n').filter((l) => l.startsWith('arch-lint-selftest:')).join('\n'), SUMMARY);
  assert.ok(!/^\s+FAIL/m.test(r.out));
  const ok = okLines(r.out);
  assert.deepEqual(ok.filter((l) => !/^(check|run) /.test(l)), FIXTURE_LINES);
  assert.deepEqual(ok.filter((l) => l.startsWith('check ')), CHECK_LINES);
  assert.deepEqual(ok.filter((l) => l.startsWith('run ')), RUN_LINES);
  assert.equal(ok.length, 45 + 32 + 4);
});

// name, setup(dir) -> extra args, expected FAIL substrings (all must appear on stderr), exit status 1 unless said otherwise.
const NEGATIVE = [
  // --config: the self-test must judge the config it is given.
  ['--config with an unmodified copy of the config still passes (control for the weakened runs below)', (d) => cfgArg(d), null],
  [
    '--config without the no-restricted-globals rule fails',
    (d) =>
      cfgArg(d, (cfg) => {
        assert.ok(cfg.rules['no-restricted-globals'] !== undefined);
        delete cfg.rules['no-restricted-globals'];
        return cfg;
      }),
    ['no-restricted-globals: expected'],
  ],
  [
    '--config with zeryth/arch-imports off fails',
    (d) =>
      cfgArg(d, (cfg) => {
        let n = 0;
        walkConfig(cfg, (o) => {
          if (o['zeryth/arch-imports'] !== undefined) (o['zeryth/arch-imports'] = 'off'), (n += 1);
        });
        assert.ok(n > 0);
        return cfg;
      }),
    ['zeryth/arch-imports: expected', 'rule zeryth/arch-imports never fired'],
  ],
  [
    '--config whose deny regex lost the dot-segment alternative fails',
    (d) =>
      cfgArg(d, (cfg) => {
        let n = 0;
        walkConfig(cfg, (o) => {
          if (typeof o.regex === 'string') (o.regex = o.regex.slice(0, o.regex.indexOf('|(^|/)'))), (n += 1);
        });
        assert.equal(n, 4);
        return cfg;
      }),
    ['dot-segments.ts: no-restricted-imports: expected'],
  ],
  [
    '--config whose deny regex lost the 257-character cap fails (the Rust twin of G3)',
    (d) =>
      cfgArg(d, (cfg) => {
        let n = 0;
        walkConfig(cfg, (o) => {
          if (typeof o.regex === 'string') (o.regex = o.regex.replace('^[\\s\\S]{257}|', '')), (n += 1);
        });
        assert.equal(n, 4);
        return cfg;
      }),
    ['long-specifier.ts: no-restricted-imports: expected 2, got 0'],
  ],
  ['--config without a value fails', () => ['--config'], ['--config needs a path']],
  ['--config naming a missing file fails', (d) => ['--config', join(d, 'no-such.oxlintrc.json')], ['oxlint']],
  // Wiring: package.json must run the self-test and every scripts/*.test.mjs.
  [
    'a narrowed "test:scripts" fails',
    (d) => (edit(d, 'package.json', 'node --test \\"scripts/*.test.mjs\\"', 'node --test scripts/ci-wiring.test.mjs'), []),
    ['package.json "test:scripts" must be node --test "scripts/*.test.mjs"'],
  ],
  [
    'a "test" script without test:scripts fails',
    (d) => (edit(d, 'package.json', 'npm run test:unit && npm run test:scripts', 'npm run test:unit'), []),
    ['package.json "test" must run test:scripts'],
  ],
  // check-arch cases: exit status, missing findings and extra findings are each compared.
  [
    'a check-arch that misses a pm-config variant fails (.yarnrc and pnpm-* are only guarded here)',
    (d) => (edit(d, 'scripts/check-arch.mjs', '|\\.yarnrc.*|pnpm-.*', ''), []),
    ['check-arch case (generated) pm-config-files', 'check-arch case (generated) pm-config-index-only'],
  ],
  [
    'a check-arch that no longer bans npm-shrinkwrap.json fails (G1)',
    (d) => (edit(d, 'scripts/check-arch.mjs', '|npm-shrinkwrap\\.json)$/i', ')$/i'), []),
    ['check-arch case (generated) shrinkwrap-link', 'check-arch case (generated) pm-config-files', 'check-arch case (generated) pm-config-index-only'],
  ],
  [
    'a check-arch that only matches *.d.ts fails (the .d. rule is only guarded here)',
    (d) => (edit(d, 'scripts/check-arch.mjs', 'export const SRC_DECLARATION = /\\.d\\./i;', 'export const SRC_DECLARATION = /\\.d\\.ts$/;'), []),
    ['check-arch case (generated) file-types'],
  ],
  [
    'a check-arch with the right count but a wrong finding text fails (missing-expectation check)',
    (d) => (edit(d, 'scripts/check-arch.mjs', "'package-manager config \"'", "'pm config \"'"), []),
    ['check-arch case (generated) pm-config-files', 'missing [.npmrc:1: package-manager config'],
  ],
  [
    'a check-arch whose shrinkwrap finding no longer says why fails (the case pins the reason text, G1)',
    (d) => (edit(d, 'scripts/check-arch.mjs', ', or an npm-shrinkwrap.json that overrides package-lock.json', ''), []),
    ['check-arch case (generated) shrinkwrap-link', 'missing text [an npm-shrinkwrap.json that overrides package-lock.json]'],
  ],
  [
    'a check-arch that passes a case that must be rejected fails (exit status check)',
    (d) => (edit(d, 'scripts/check-arch.mjs', "if (rel === base && LINT_CONTROL_ALLOWED.includes(base)) continue;", 'continue;'), []),
    ['check-arch case (generated) lint-control-files'],
  ],
  [
    'a checks/ directory without a CHECK_CASES entry fails',
    (d) => (mkdirSync(join(d, 'test/arch-lint-fixtures/checks/stray')), writeFileSync(join(d, 'test/arch-lint-fixtures/checks/stray/package.json'), '{}\n'), []),
    ['checks/stray has no CHECK_CASES entry'],
  ],
  [
    'a CHECK_CASES entry whose directory is gone fails',
    (d) => (rmSync(join(d, 'test/arch-lint-fixtures/checks/clean'), { recursive: true }), []),
    ['CHECK_CASES lists checks/clean but the directory is missing'],
  ],
  // The comparison itself: exit status, extra findings, a spurious finding on a clean case, index-only coverage.
  [
    'a check-arch that reports a finding twice fails (extra-findings check)',
    (d) => (edit(d, 'scripts/check-arch.mjs', '      continue;\n    }\n    if (!LINT_CONTROL_FILE.test(base)) continue;', '    }\n    if (!LINT_CONTROL_FILE.test(base) && !PM_CONFIG_FILE.test(base)) continue;'), []),
    ['check-arch case (generated) pm-config-files', 'FAIL lines (want'],
  ],
  [
    'a check-arch that finds everything but exits 0 fails (exit status check)',
    (d) => (edit(d, 'scripts/check-arch.mjs', '  if (findings.length > 0) process.exit(1);\n', ''), []),
    ['check-arch case (generated) pm-config-files: exit 0 (want 1)'],
  ],
  [
    'a check-arch that prints a FAIL line on a clean case but exits 0 fails',
    (d) => (edit(d, 'scripts/check-arch.mjs', '  if (findings.length > 0) process.exit(1);\n', "  console.error('check-arch: FAIL spurious:1: x');\n  if (findings.length > 0) process.exit(1);\n"), []),
    ['check-arch case clean: exit 0 (want 0)'],
  ],
  [
    'a check-arch that only scans the work tree fails the index-only cases (the removal step is real)',
    (d) => (edit(d, 'scripts/check-arch.mjs', '[...new Set([...allFs, ...tracked])]', '[...new Set([...allFs])]'), []),
    ['check-arch case (generated) pm-config-index-only'],
  ],
  // run-oxlint cases.
  [
    'a run-oxlint that stops linting .mjs fails (diagnostic check)',
    (d) => (edit(d, 'scripts/run-oxlint.mjs', 'const LINTABLE = /\\.(?:[cm]?[jt]sx?)$/;', 'const LINTABLE = /\\.(?:c?[jt]sx?)$/;'), []),
    ['run-oxlint case lints-the-git-list', 'no diagnostic for test/t.mjs'],
  ],
  [
    'a run-oxlint that leaves the output format to oxlint fails under GITHUB_ACTIONS (annotation format hides the diagnostics)',
    (d) => (edit(d, 'scripts/run-oxlint.mjs', "'--disable-nested-config', '-f', 'default', ", "'--disable-nested-config', "), []),
    ['run-oxlint case lints-the-git-list-under-github-actions', 'no diagnostic for test/t.mjs'],
  ],
  [
    'a run-oxlint that lints the fixtures fails (skip check)',
    (d) => (edit(d, 'scripts/run-oxlint.mjs', "const EXCLUDE = 'test/arch-lint-fixtures/';", "const EXCLUDE = 'test/arch-lint-fixtures-x/';"), []),
    ['run-oxlint case lints-the-git-list', 'test/arch-lint-fixtures/src/f.ts was linted'],
  ],
  [
    'a run-oxlint that reports errors through a FAIL line fails where none is expected',
    (d) => (edit(d, 'scripts/run-oxlint.mjs', '  if (v.code !== 0) process.exit(v.code);\n', "  if (v.code !== 0) die('oxlint reported errors');\n"), []),
    ['run-oxlint case lints-the-git-list', 'unexpected run-oxlint FAIL line'],
  ],
  [
    'a run-oxlint that exits 0 after lint errors fails (exit status check)',
    (d) => (edit(d, 'scripts/run-oxlint.mjs', '  if (v.code !== 0) process.exit(v.code);\n', ''), []),
    ['run-oxlint case lints-the-git-list: exit 0 (want 1)'],
  ],
  [
    'a run-oxlint without the "ok (N files" line fails',
    (d) => (edit(d, 'scripts/run-oxlint.mjs', "console.log('run-oxlint: ok (' + ", "console.log('run-oxlint: fine (' + "), []),
    ['run-oxlint case clean-list-passes', 'no "run-oxlint: ok (N files" line'],
  ],
  [
    'a run-oxlint that refuses with another message fails',
    (d) => (edit(d, 'scripts/run-oxlint.mjs', "no files under src/ in the git file list", 'nothing to do'), []),
    ['run-oxlint case refuses-without-src', 'missing "run-oxlint: FAIL no files under src/"'],
  ],
  // Fixtures: expectations are exact, a header is required, oxlint must lint every fixture.
  [
    'a fixture that violates a rule its header says is clean fails',
    (d) => (writeFileSync(join(d, 'test/arch-lint-fixtures/src/misc/planted-clean.ts'), "// arch-lint-expect: none\nimport 'node:net';\n"), []),
    ['planted-clean.ts: no-restricted-imports: expected 0, got 1'],
  ],
  [
    'a fixture without an arch-lint header fails',
    (d) => (writeFileSync(join(d, 'test/arch-lint-fixtures/src/misc/planted-nohead.ts'), "import 'node:net';\n"), []),
    ['planted-nohead.ts: no "// arch-lint-expect:" or "// arch-lint-gap:" header'],
  ],
  [
    'a fixture with an unknown rule in its header fails',
    (d) => (writeFileSync(join(d, 'test/arch-lint-fixtures/src/misc/planted-badrule.ts'), '// arch-lint-expect: no-such-rule=1\nexport {};\n'), []),
    ['planted-badrule.ts: bad expectation "no-such-rule=1"'],
  ],
  [
    'a known-gap fixture that oxlint now catches fails (the gap list stays honest)',
    (d) => (writeFileSync(join(d, 'test/arch-lint-fixtures/src/misc/planted-gap.ts'), "// arch-lint-gap: not really a gap\nimport 'node:net';\n"), []),
    ['planted-gap.ts: no-restricted-imports: expected 0, got 1', 'known gap closed?'],
  ],
  [
    'a fixture oxlint skips (ignore pattern) fails the file count check',
    (d) => {
      writeFileSync(join(d, 'test/arch-lint-fixtures/src/misc/skipped.ts'), '// arch-lint-expect: none\nexport {};\n');
      return cfgArg(d, (cfg) => {
        cfg.ignorePatterns.push('test/arch-lint-fixtures/src/misc/skipped.ts');
        return cfg;
      });
    },
    ['some were skipped'],
  ],
  [
    'no fixtures at all fails',
    (d) => (rmSync(join(d, 'test/arch-lint-fixtures/src'), { recursive: true }), []),
    ['arch-lint-selftest: FAIL'],
  ],
  [
    'an empty fixtures directory is refused with its own message, not left to crash later',
    (d) => (rmSync(join(d, 'test/arch-lint-fixtures'), { recursive: true }), mkdirSync(join(d, 'test/arch-lint-fixtures')), []),
    ['arch-lint-selftest: FAIL no fixtures found under test/arch-lint-fixtures'],
  ],
  [
    'a rule that no fixture header expects fails, besides the per-fixture count mismatches',
    (d) => {
      let n = 0;
      for (const f of tsFiles(join(d, 'test/arch-lint-fixtures'))) {
        const text = readFileSync(f, 'utf8');
        const out = text.replace(/^\/\/ arch-lint-expect:(.*)$/m, (_, body) => {
          const kept = body.split(',').filter((part) => !/^\s*no-restricted-globals=/.test(part));
          if (kept.length !== body.split(',').length) n += 1;
          const rest = kept.join(',').trim();
          return '// arch-lint-expect: ' + (rest === '' ? 'none' : rest);
        });
        if (out !== text) writeFileSync(f, out);
      }
      assert.ok(n > 0);
      return [];
    },
    ['arch-lint-selftest: FAIL no fixture expects rule no-restricted-globals'],
  ],
  [
    'oxlint exiting 0 (every rule downgraded to warn) fails even though the diagnostics are all there',
    (d) =>
      cfgArg(d, (cfg) => {
        let n = 0;
        const downgrade = (node) => {
          if (Array.isArray(node)) {
            if (node[0] === 'error') (node[0] = 'warn'), (n += 1);
            node.forEach(downgrade);
          } else if (node !== null && typeof node === 'object') {
            for (const [k, v] of Object.entries(node)) {
              if (v === 'error') (node[k] = 'warn'), (n += 1);
              else downgrade(v);
            }
          }
        };
        downgrade(cfg);
        assert.ok(n > 0);
        return cfg;
      }),
    ['oxlint exited 0, expected 1'],
  ],
];

describe('negative runs: one broken thing each, the self-test must exit 1 with the matching FAIL line', { concurrency: 4 }, () => {
  for (const [name, setup, expectFail] of NEGATIVE) {
    test(name, async () => {
      const dir = mirror();
      const args = setup(dir);
      seal(dir);
      const r = await run(dir, args);
      if (expectFail === null) {
        assert.equal(r.status, 0, r.out + r.err);
        assert.match(r.out, /^arch-lint-selftest: ok /m);
        return;
      }
      const all = r.out + r.err;
      assert.equal(r.status, 1, all.slice(0, 1500));
      assert.doesNotMatch(r.out, /^arch-lint-selftest: ok /m);
      for (const s of expectFail) assert.ok(all.includes(s), 'missing ' + JSON.stringify(s) + ' in ' + all.slice(0, 2500));
    });
  }
});

// A git that fails inside the generated check-arch cases (GIT_DIR points below a file, so "git init" cannot create it) is
// reported with the failing command, not swallowed.
test('a failing git step in a generated case is reported with the command', async () => {
  const dir = mirror();
  seal(dir);
  const r = await run(dir, [], { ...process.env, GIT_DIR: '/dev/null/no-such-git-dir' });
  assert.equal(r.status, 1, r.out + r.err);
  const all = r.out + r.err;
  assert.ok(all.includes('generated case node-modules-tracked: git init -q failed'), all.slice(0, 2500));
  assert.ok(all.includes('generated case node-modules-tracked: git add -f -A failed'), all.slice(0, 2500));
});
