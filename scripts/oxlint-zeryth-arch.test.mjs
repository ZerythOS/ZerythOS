// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Unit tests for the zeryth/arch-imports rule with a hand-built context. They pin what a real oxlint run cannot provoke:
// specifier offsets that disagree with the source text (alpha-API drift) must be reported, never skipped. They also pin
// the specifier deny pattern (security review gate 5 F2) and that every "regex" entry in .oxlintrc.json is its exact twin.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import plugin, { DENY_SPECIFIER_SOURCE } from './oxlint-zeryth-arch.mjs';

const cwd = '/repo';
const rule = plugin.rules['arch-imports'];

function lint(text, build) {
  const reports = [];
  const visitors = rule.create({
    sourceCode: { text },
    filename: join(cwd, 'src', 'a.ts'),
    cwd,
    report: (r) => reports.push(r.message),
  });
  for (const [type, node] of build(text)) visitors[type](node);
  return reports;
}

// A Literal node for the first occurrence of `raw` in `text`, shifted by `shift` characters.
function literal(text, raw, shift = 0) {
  const start = text.indexOf(raw) + shift;
  return { type: 'Literal', value: JSON.parse(raw.replace(/^'|'$/g, '"')), raw, start, end: start + raw.length };
}

test('a static import with aligned offsets is clean', () => {
  const text = "import './b.ts';\n";
  assert.deepEqual(lint(text, (t) => [['ImportDeclaration', { start: 0, end: t.length, source: literal(t, "'./b.ts'") }]]), []);
});

test('a dynamic import with aligned offsets is clean', () => {
  const text = "void import('./b.ts');\n";
  const start = text.indexOf('import');
  assert.deepEqual(lint(text, (t) => [['ImportExpression', { start, end: t.length - 2, source: literal(t, "'./b.ts'") }]]), []);
});

test('offsets that do not cut out source.raw are reported (static and dynamic)', () => {
  const text = "import './b.ts';\nvoid import('./c.ts');\n";
  const r = lint(text, (t) => [
    ['ImportDeclaration', { start: 0, end: 16, source: literal(t, "'./b.ts'", 1) }],
    ['ImportExpression', { start: t.indexOf('import', 5), end: t.length - 2, source: literal(t, "'./c.ts'", -1) }],
  ]);
  assert.equal(r.length, 2);
  for (const m of r) assert.match(m, /offsets do not match the source text/);
});

test('a missing raw is reported', () => {
  const text = "import './b.ts';\n";
  const r = lint(text, (t) => {
    const src = literal(t, "'./b.ts'");
    delete src.raw;
    return [['ImportDeclaration', { start: 0, end: 16, source: src }]];
  });
  assert.equal(r.length, 1);
  assert.match(r[0], /offsets do not match/);
});

// Every no-restricted-imports "regex" pattern in the config, wherever it sits (top level or an override).
function configRegexes(node, out = []) {
  if (Array.isArray(node)) for (const v of node) configRegexes(v, out);
  else if (node !== null && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === 'regex') out.push(v);
      else configRegexes(v, out);
    }
  }
  return out;
}

test('.oxlintrc.json carries the plugin deny pattern, verbatim, in the top-level rules and in every zone that sets one', () => {
  const cfg = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '.oxlintrc.json'), 'utf8'));
  const all = configRegexes(cfg);
  assert.equal(all.length, 4);
  for (const r of all) assert.equal(r, '(?i)' + DENY_SPECIFIER_SOURCE);
  assert.equal(configRegexes(cfg.rules).length, 1);
  const zones = cfg.overrides.filter((o) => configRegexes(o.rules).length > 0).map((o) => o.files[0]);
  assert.deepEqual(zones.sort(), ['src/engine/**', 'src/net/**', 'src/toolpath/**']);
});

// The rule's verdict on one static import of `spec` from src/misc/a.ts.
function verdict(spec) {
  const raw = JSON.stringify(spec);
  const text = 'import ' + raw + ';\n';
  const reports = [];
  const visitors = rule.create({ sourceCode: { text }, filename: join(cwd, 'src', 'misc', 'a.ts'), cwd, report: (r) => reports.push(r.message) });
  visitors.ImportDeclaration({ start: 0, end: text.length - 1, source: { type: 'Literal', value: spec, raw, start: 7, end: 7 + raw.length } });
  return reports;
}

test('dot, dot-dot and empty segments after the leading ./ ../ run are rejected, bare specifiers included (F2)', () => {
  for (const spec of [
    'pkg/../x',
    'pkg/./x',
    'pkg//x',
    'pkg/',
    'pkg/.',
    'pkg/..',
    '@s/p/../x',
    'detect-libc/../../evil.ts',
    'PKG/../X',
    'node:fs/../x',
    './a/../b.ts',
    './a/./b.ts',
    './/a.ts',
    './a/',
    '../misc/../../x',
    '.../../x',
    'a.b/../c',
    '',
  ]) {
    const r = verdict(spec);
    assert.equal(r.length, 1, JSON.stringify(spec));
    assert.match(r[0], /outside the allowed pattern|is empty/, JSON.stringify(spec));
  }
});

test('a leading ./ ../ run stays allowed; such a specifier is resolved and must stay in the zone (F2)', () => {
  for (const spec of ['./b.ts', '../misc/b.ts', './../misc/b.ts', '.././misc/b.ts', '.', '..', './', '../', './.', '../.', 'zod', 'zod/v4', '@types/node', 'node:net', 'x/.../y', 'x/.hidden', 'a.b/c.d']) {
    assert.deepEqual(verdict(spec), [], JSON.stringify(spec));
  }
  for (const spec of ['./../../x', '../../x.ts', './../../../src-x/y.ts', '../..', '../../']) {
    const r = verdict(spec);
    assert.equal(r.length, 1, JSON.stringify(spec));
    assert.match(r[0], /resolves outside src\//, JSON.stringify(spec));
  }
});

test('a template literal is reported as a non-literal specifier, not only by the offset check', () => {
  const text = 'void import(`node:net`);\n';
  const start = text.indexOf('import');
  const tpl = { type: 'TemplateLiteral', quasis: [], expressions: [], start: text.indexOf('`'), end: text.lastIndexOf('`') + 1 };
  const r = lint(text, () => [['ImportExpression', { start, end: text.length - 2, source: tpl }]]);
  assert.equal(r.length, 1);
  assert.match(r[0], /must be a plain string literal/);
});

test('a file outside every src zone is reported, not skipped', () => {
  const text = "import './b.ts';\n";
  const reports = [];
  const v = rule.create({ sourceCode: { text }, filename: join(cwd, 'scripts', 'a.ts'), cwd, report: (r) => reports.push(r.message) });
  v.ImportDeclaration({ start: 0, end: 16, source: literal(text, "'./b.ts'") });
  assert.equal(reports.length, 1);
  assert.match(reports[0], /not under a known src zone/);
});

test('the other deny alternatives still fire (schemes, characters, absolute, self-name)', () => {
  for (const spec of ['data:text/javascript,x', 'BLOB:x', 'https://x/y', 'http:x', 'file:///x', 'a b', 'a\\b', 'a%2e', '#x', '/abs', '\tnode:net']) {
    assert.equal(verdict(spec).length, 1, JSON.stringify(spec));
  }
  assert.match(verdict('zerythos/x')[0], /self-name/);
  assert.match(verdict('ZERYTHOS')[0], /self-name/);
});

// The rule's verdict on one static import of `spec` from `file` (relative to the cwd).
function verdictAt(file, spec) {
  const raw = JSON.stringify(spec);
  const text = 'import ' + raw + ';\n';
  const reports = [];
  const visitors = rule.create({ sourceCode: { text }, filename: join(cwd, file), cwd, report: (r) => reports.push(r.message) });
  visitors.ImportDeclaration({ start: 0, end: text.length - 1, source: { type: 'Literal', value: spec, raw, start: 7, end: 7 + raw.length } });
  return reports;
}

test('relative specifiers must stay inside the zone root, separator-aware (inside(), G2)', () => {
  // "../../src-x" from src/misc is /repo/src-x: it starts with "/repo/src" but is a sibling, not inside src/.
  for (const spec of ['../../src-x/y.ts', '../../src-x', '../../srcx.ts', '../../src.ts', '../../../src/x.ts']) {
    const r = verdictAt('src/misc/a.ts', spec);
    assert.equal(r.length, 1, spec);
    assert.match(r[0], /resolves outside src\//, spec);
  }
  // The root itself and everything below it is inside.
  for (const spec of ['..', '../', '../x.ts', '../net/x.ts', '../../src/x.ts', './b.ts']) assert.deepEqual(verdictAt('src/misc/a.ts', spec), [], spec);
  // The same for the self-test fixture zone, and the two zones do not leak into each other.
  const fx = 'test/arch-lint-fixtures/src/misc/a.ts';
  for (const spec of ['../../src-x/y.ts', '../../../x.ts', '../../../../../src/x.ts', '../../../../src/x.ts']) {
    const r = verdictAt(fx, spec);
    assert.equal(r.length, 1, spec);
    assert.match(r[0], /resolves outside src\//, spec);
  }
  for (const spec of ['..', '../x.ts', '../../src/x.ts']) assert.deepEqual(verdictAt(fx, spec), [], spec);
});

// The rule's verdict on one import() whose text is `text`; the specifier is the first string literal in it.
function dynamicVerdict(text) {
  const m = /(['"])\.\/b\.ts\1/.exec(text);
  assert.ok(m, 'test text needs ./b.ts');
  const raw = m[0];
  const reports = [];
  const visitors = rule.create({ sourceCode: { text }, filename: join(cwd, 'src', 'a.ts'), cwd, report: (r) => reports.push(r.message) });
  const start = text.indexOf('import');
  visitors.ImportExpression({ start, end: text.length, source: { type: 'Literal', value: './b.ts', raw, start: m.index, end: m.index + raw.length } });
  return reports;
}

test('import() is accepted only as import, optional space/tab/CR/LF, "(", optional space/tab/CR/LF, literal (paren check, G2)', () => {
  // Trivia after the literal does not matter: the specifier is still that literal.
  for (const text of ["void import('./b.ts' /* after */);", "void import('./b.ts', { with: { type: 'json' } });", "void import('./b.ts');", "void import ('./b.ts');", "void import(  './b.ts' );", "void import(\n\t'./b.ts');", "void import\r\n(\r\n'./b.ts');", 'void import("./b.ts");']) {
    assert.deepEqual(dynamicVerdict(text), [], JSON.stringify(text));
  }
  for (const text of [
    "void import(('./b.ts'));", // oxlint strips the parentheses from the AST; the source text still has them
    "void import( ( './b.ts' ) );",
    "void import(/* c */'./b.ts');",
    "void import(// c\n'./b.ts');",
    "void import.source('./b.ts');",
    "void import.defer('./b.ts');",
    "void import ('./b.ts');",
    "void import( './b.ts');",
    "void import\f('./b.ts');",
    "void import\v('./b.ts');",
    "void import ('./b.ts');",
    "void import(﻿'./b.ts');",
    "void import(,'./b.ts');",
    "void import(x, './b.ts');",
  ]) {
    const r = dynamicVerdict(text);
    assert.equal(r.length, 1, JSON.stringify(text));
    assert.match(r[0], /import\(\) must be written exactly as import\(<string literal>\)/, JSON.stringify(text));
  }
});

test('a specifier of 257 or more characters is denied, 256 is not (G3)', () => {
  assert.deepEqual(verdictAt('src/misc/a.ts', 'a'.repeat(256)), []);
  assert.equal(verdictAt('src/misc/a.ts', 'a'.repeat(257)).length, 1);
  assert.match(verdictAt('src/misc/a.ts', 'a'.repeat(257))[0], /has 257 or more characters/);
  assert.equal(verdictAt('src/misc/a.ts', 'a'.repeat(1000)).length, 1);
  assert.equal(new RegExp(DENY_SPECIFIER_SOURCE, 'i').test('a\n'.repeat(200)), true, 'line terminators count too');
  assert.match(DENY_SPECIFIER_SOURCE, /^\^\[\\s\\S\]\{257\}\|/, 'the length cap is the first alternative');
});

test('the deny pattern is linear on long input: 1e5 characters finish well under one second (G3, V8 backtracking; the quadratic form took 7.5 s)', () => {
  const re = new RegExp(DENY_SPECIFIER_SOURCE, 'i');
  const inputs = {
    'a x 1e5': 'a'.repeat(1e5),
    'a x 3e4 / b x 3e4': 'a'.repeat(3e4) + '/' + 'b'.repeat(3e4),
    '(ab/) x 3e4': 'ab/'.repeat(3e4),
    '(a.) x 5e4': 'a.'.repeat(5e4),
    '(a/.x) x 2.5e4': 'a/.x'.repeat(2.5e4),
    // "." does not match a line terminator: a length cap written with it is bypassed by a terminator in the first 256.
    '100 a, LF, a x 1e5': 'a'.repeat(100) + '\n' + 'a'.repeat(1e5),
    '100 a, CR, a x 1e5': 'a'.repeat(100) + '\r' + 'a'.repeat(1e5),
    '100 a, U+2028, a x 1e5': 'a'.repeat(100) + ' ' + 'a'.repeat(1e5),
    '255 a, U+2029, a x 1e5': 'a'.repeat(255) + ' ' + 'a'.repeat(1e5),
  };
  for (const [label, input] of Object.entries(inputs)) {
    const t0 = performance.now();
    const hit = re.test(input);
    const ms = performance.now() - t0;
    assert.equal(hit, true, label);
    assert.ok(ms < 500, label + ': ' + ms.toFixed(1) + ' ms');
  }
  const t0 = performance.now();
  assert.equal(verdictAt('src/misc/a.ts', 'a'.repeat(1e5)).length, 1);
  assert.ok(performance.now() - t0 < 500, 'rule verdict on 1e5 characters');
});
