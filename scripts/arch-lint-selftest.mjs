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
// Only the ARCH_RULES below are compared. Other diagnostics (type-aware noise on fixtures) are ignored.
//
// Usage: node scripts/arch-lint-selftest.mjs [--config <path>]
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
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
];

const argv = process.argv.slice(2);
const ci = argv.indexOf('--config');
const config = ci >= 0 ? (argv[ci + 1] ?? '') : '.oxlintrc.json';
if (config === '') fail(['--config needs a path']);

const failures = [];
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
  [join(root, 'node_modules/oxlint/bin/oxlint'), '-c', config, '-f', 'json', FIXTURES],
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

if (failures.length > 0) fail(failures);
console.log(
  'arch-lint-selftest: ok (oxlint exit 1 as required; ' +
    String(expectations.size) + ' fixtures, ' + String(ARCH_RULES.length) + ' rules each fired)',
);
