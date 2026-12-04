// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PM_CONFIG_FILE, SRC_DECLARATION, configAliases, disableDirectives, listFilesError, lockKeyName, lockfileSources, packageAliases, packageDependencySpecs, registryTarball } from './check-arch.mjs';

test('disableDirectives flags every inline disable/enable spelling with its line', () => {
  assert.equal(disableDirectives('// oxlint-disable-next-line zeryth/arch-imports\nx;').length, 1);
  assert.equal(disableDirectives('x; // eslint-disable-line no-restricted-imports').length, 1);
  assert.equal(disableDirectives('/* eslint-disable */').length, 1);
  assert.equal(disableDirectives('/* OXLINT-DISABLE */').length, 1);
  assert.equal(disableDirectives('// oxlint-enable').length, 1);
  assert.equal(disableDirectives('a\nb\n// oxlint-disable')[0].line, 3);
  assert.equal(disableDirectives('// oxlint-disable\n// eslint-disable-line').length, 2);
});

test('disableDirectives leaves ordinary code and other comments alone', () => {
  assert.equal(disableDirectives('const a = 1; // disable the thing\n').length, 0);
  assert.equal(disableDirectives('// lint is fine\nvoid import("./x.ts");').length, 0);
});

test('configAliases reads the resolved compilerOptions only', () => {
  assert.equal(configAliases({ compilerOptions: { paths: {} } }).length, 1);
  assert.equal(configAliases({ compilerOptions: { baseUrl: '/x', rootDirs: [] } }).length, 2);
  assert.equal(configAliases({ compilerOptions: { strict: true } }).length, 0);
  assert.equal(configAliases({}).length, 0);
  assert.equal(configAliases(null).length, 0);
});

test('packageAliases flags imports and exports, and fails loudly on bad JSON', () => {
  assert.equal(packageAliases('{"imports":{"#a":"./a.js"}}').length, 1);
  assert.equal(packageAliases('{"name":"x","exports":"./i.js"}').length, 1);
  assert.equal(packageAliases('{"exports":{},"imports":{}}').length, 2);
  assert.equal(packageAliases('{"\\u0065xports":"./i.js"}').length, 1);
  assert.equal(packageAliases('{"workspaces":["test/support"]}').length, 1);
  assert.equal(packageAliases('{"scripts":{"imports":"x"},"name":"y"}').length, 0);
  assert.match(packageAliases('{oops')[0].reason, /not valid JSON/);
});

test('listFilesError: a non-zero exit is clean only with at least one diagnostic, all TS18003 (N6)', () => {
  const noInputs = "tsconfig.json: error TS18003: No inputs were found in config file 'tsconfig.json'.";
  assert.equal(listFilesError(false, 'src/a.ts\n'), undefined);
  assert.equal(listFilesError(true, noInputs), undefined);
  assert.match(listFilesError(true, '') ?? '', /failed without a TS diagnostic/);
  assert.match(listFilesError(true, 'Segmentation fault (core dumped)') ?? '', /failed without a TS diagnostic/);
  assert.match(listFilesError(true, noInputs + '\ntsconfig.json: error TS5083: Cannot read file') ?? '', /could not resolve/);
  assert.match(listFilesError(false, 'tsconfig.json: error TS5024: bad option') ?? '', /could not resolve/);
});

test('packageDependencySpecs allows exact semver versions only (N4, F1)', () => {
  const ok = { dependencies: { a: '1.2.3', e: '1.0.0-rc.1+build', g: '0.0.0', h: '10.20.30-a-b.c+d-e.f' }, devDependencies: { f: '2.0.0' } };
  assert.deepEqual(packageDependencySpecs(JSON.stringify(ok)), []);
  const bad = {
    dependencies: { a: 'file:test/support', b: 'link:../x', c: 'workspace:*', d: 'github:u/r' },
    devDependencies: { e: 'git+https://example.com/r.git', f: 'https://example.com/x.tgz', g: 'npm:other@1', h: 'u/r' },
    optionalDependencies: { i: './local', j: 'test/support' },
    peerDependencies: { k: 'file:..' },
  };
  assert.equal(packageDependencySpecs(JSON.stringify(bad)).length, 11);
  // F1: tarball and directory specs npm-package-arg accepts without ":" or "/", ranges, tags and near-misses.
  // "1.0.0-x.tgz" is a valid semver version that npm-package-arg still reads as a file spec (ends in .tgz/.tar/.tar.gz).
  for (const spec of ['1.0.0-x.tgz', '1.0.0+b.tgz', '1.0.0-x.TGZ', '1.0.0-x.tar', '1.0.0-x.tar.gz', '1.0.0-..', '1.0.0-.x', '1.0.0-a..b', '1.0.0+..', '1.0.0-x.tgz.']) {
    assert.equal(packageDependencySpecs(JSON.stringify({ dependencies: { a: spec } })).length, 1, JSON.stringify(spec));
    assert.equal(packageDependencySpecs(JSON.stringify({ overrides: { a: spec } })).length, 1, 'overrides ' + JSON.stringify(spec));
  }
  assert.deepEqual(packageDependencySpecs(JSON.stringify({ dependencies: { a: '1.0.0-tgz', b: '1.0.0-x.tgzz', c: '1.0.0+tar' } })), []);
  for (const spec of ['h.tgz', 'h.tar.gz', '.', '..', '.x', '^1.0.0', '~1.0.0', '>=1 <2', '1.x', '1', '1.0', 'latest', '*', '', ' 1.0.0', '1.0.0 ', 'v1.0.0', '=1.0.0', '1.0.0-', '1.0.0+', '1.0.0\n', '01.0.0.0', '1.0.0||2.0.0']) {
    assert.equal(packageDependencySpecs(JSON.stringify({ dependencies: { a: spec } })).length, 1, JSON.stringify(spec));
  }
  assert.equal(packageDependencySpecs('{"dependencies":{"a":1}}').length, 1);
  assert.equal(packageDependencySpecs('{"dependencies":["a"]}').length, 1);
  assert.match(packageDependencySpecs('{oops')[0].reason, /not valid JSON/);
});

test('packageDependencySpecs checks every dependency field and the names (F1)', () => {
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const hits = packageDependencySpecs(JSON.stringify({ [field]: { a: 'h.tgz' } }));
    assert.equal(hits.length, 1, field);
    assert.match(hits[0].reason, new RegExp('^package\\.json ' + field + ' "a": spec "h\\.tgz" is not an exact semver version'));
    assert.equal(packageDependencySpecs(JSON.stringify({ [field]: 'x' })).length, 1, field + ' not an object');
  }
  for (const name of ['../x', 'a/b', 'A', '.a', '_a', '@s', '@s/', '@s/b/c', 'a b', '']) {
    const hits = packageDependencySpecs(JSON.stringify({ dependencies: { [name]: '1.0.0' } }));
    assert.equal(hits.length, 1, JSON.stringify(name));
    assert.match(hits[0].reason, /not a valid npm package name/);
  }
  for (const name of ['a', '@s/b', 'a.b', 'a-b_c~d', '@types/node', '0']) {
    assert.deepEqual(packageDependencySpecs(JSON.stringify({ dependencies: { [name]: '1.0.0' } })), [], name);
  }
});

test('packageDependencySpecs: overrides take exact versions or a "$name" reference (F1)', () => {
  assert.equal(packageDependencySpecs('{"overrides":{"a":"file:x","b":{".":"1.0.0","c":"link:y"},"d":"$d"}}').length, 2);
  assert.deepEqual(packageDependencySpecs('{"overrides":{"a":"1.0.0","b":{".":"2.0.0","c":"$c"},"@s/d":"$@s/d"}}'), []);
  for (const v of ['^1.0.0', 'latest', 'h.tgz', '$', '$../x', '$a b', '$A', 'x$a', 1, null, ['1.0.0']]) {
    assert.equal(packageDependencySpecs(JSON.stringify({ overrides: { a: v } })).length, 1, JSON.stringify(v));
  }
  assert.equal(packageDependencySpecs(JSON.stringify({ overrides: '1.0.0' })).length, 0);
  assert.equal(packageDependencySpecs(JSON.stringify({ overrides: 'h.tgz' })).length, 1);
});

test('lockKeyName takes the name from a node_modules chain and rejects anything else (F6)', () => {
  assert.equal(lockKeyName('node_modules/a'), 'a');
  assert.equal(lockKeyName('node_modules/@s/b'), '@s/b');
  assert.equal(lockKeyName('node_modules/a/node_modules/@s/b'), '@s/b');
  assert.equal(lockKeyName('node_modules/@s/b/node_modules/c'), 'c');
  for (const k of ['', 'a', 'src/x', 'src/node_modules/a', 'xnode_modules/a', 'node_modules/', 'node_modules/../x', 'node_modules/a/b', 'node_modules/A', 'node_modules/@s', 'node_modules/a/node_modules/../b', 'node_modules/a/x/node_modules/b', 'node_modules/a/']) {
    assert.equal(lockKeyName(k), undefined, k);
  }
});

test('registryTarball builds the npm registry URL, scope kept in the path, not in the file name (F6)', () => {
  assert.equal(registryTarball('a', '1.0.0'), 'https://registry.npmjs.org/a/-/a-1.0.0.tgz');
  assert.equal(registryTarball('@types/node', '26.6.11'), 'https://registry.npmjs.org/@types/node/-/node-26.6.11.tgz');
});

test('lockfileSources accepts exactly the registry tarball for the key name and version (N4, F6)', () => {
  const lock = (packages) => JSON.stringify({ packages });
  const reg = 'https://registry.npmjs.org/a/-/a-1.0.0.tgz';
  assert.deepEqual(lockfileSources(lock({ '': {}, 'node_modules/a': { version: '1.0.0', resolved: reg } })), []);
  assert.deepEqual(lockfileSources(lock({ 'node_modules/a': { name: 'a', version: '1.0.0', resolved: reg } })), []);
  assert.deepEqual(lockfileSources(lock({ 'node_modules/@s/b': { version: '2.0.0-rc.1', resolved: 'https://registry.npmjs.org/@s/b/-/b-2.0.0-rc.1.tgz' } })), []);
  const one = (entry, key = 'node_modules/a') => lockfileSources(lock({ [key]: entry }));
  assert.match(one({ resolved: 'test/support', link: true })[0].reason, /is a link/);
  for (const link of [1, 'true', 'yes', false, null]) assert.match(one({ version: '1.0.0', resolved: reg, link })[0].reason, /is a link/, JSON.stringify(link));
  assert.match(one({ version: '1.0.0', resolved: 'file:../a.tgz' })[0].reason, /must resolve to exactly https:\/\/registry\.npmjs\.org\/a\/-\/a-1\.0\.0\.tgz/);
  assert.match(one({ version: '1.0.0' })[0].reason, /must resolve to exactly/);
  assert.match(one({ resolved: reg })[0].reason, /no exact semver version/);
  assert.match(one({ version: '^1.0.0', resolved: reg })[0].reason, /no exact semver version/);
  assert.match(one({ name: 'evil', version: '1.0.0', resolved: reg })[0].reason, /installs "evil" under another name/);
  assert.match(one('x')[0].reason, /is not an object/);
  assert.match(one({ version: '1.0.0', resolved: reg }, 'src/a')[0].reason, /not a node_modules\/<valid npm name> path/);
  for (const resolved of [
    'https://registry.npmjs.org/evil/-/evil-1.0.0.tgz',
    'https://registry.npmjs.org/a/-/a-1.0.1.tgz',
    'https://registry.npmjs.org/A/-/a-1.0.0.tgz',
    'https://REGISTRY.npmjs.org/a/-/a-1.0.0.tgz',
    'http://registry.npmjs.org/a/-/a-1.0.0.tgz',
    'https://registry.npmjs.org/a/-/a-1.0.0.tgz?x',
    'https://registry.npmjs.org/a/-/a-1.0.0.tgz/',
    'https://registry.npmjs.org//a/-/a-1.0.0.tgz',
    'https://registry.npmjs.org/a/-/../../evil/-/evil-1.0.0.tgz',
    'https://registry.npmjs.org/%61/-/a-1.0.0.tgz',
    'https://registry.npmjs.org.evil.example/a/-/a-1.0.0.tgz',
    'https://registry.npmjs.org/a/-/a-1.0.0.TGZ',
    'https://registry.npmjs.org:443/a/-/a-1.0.0.tgz',
  ]) {
    assert.equal(one({ version: '1.0.0', resolved }).length, 1, resolved);
  }
  assert.equal(lockfileSources('{}').length, 1);
  assert.equal(lockfileSources('{"packages":[]}').length, 1);
  assert.match(lockfileSources('{oops')[0].reason, /not valid JSON/);
});

test('lockfileSources checks packages[""] dependency specs like package.json (F1)', () => {
  const hits = lockfileSources(JSON.stringify({ packages: { '': { name: 'g', dependencies: { h: 'h.tgz' }, devDependencies: { k: '1.0.0' } } } }));
  assert.equal(hits.length, 1);
  assert.match(hits[0].reason, /^package-lock\.json packages\[""\] dependencies "h": spec "h\.tgz" is not an exact semver version/);
  assert.equal(lockfileSources(JSON.stringify({ packages: { '': { optionalDependencies: { a: '.' }, peerDependencies: { b: '^1.0.0' }, overrides: { c: 'file:x' } } } })).length, 3);
});

test('PM_CONFIG_FILE matches .npmrc, .yarnrc*, pnpm-* and npm-shrinkwrap.json (F3, G1), case-insensitive, whole base name only', () => {
  for (const base of ['.npmrc', '.NPMRC', '.Npmrc', '.yarnrc', '.yarnrc.yml', '.yarnrc.yaml', '.yarnrc-x', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'PNPM-x', 'pnpm-', 'npm-shrinkwrap.json', 'NPM-SHRINKWRAP.JSON', 'Npm-Shrinkwrap.Json']) {
    assert.ok(PM_CONFIG_FILE.test(base), base);
  }
  for (const base of ['npmrc', 'x.npmrc', '.npmrc.md', '.npmrcx', 'a.npmrc', 'yarnrc', 'x.yarnrc', 'pnpm', 'apnpm-x', 'x-pnpm-x', 'package-lock.json', 'package.json', 'npm-shrinkwrap.json5', 'npm-shrinkwrap.jsonx', 'npm-shrinkwrap.json.bak', 'my-npm-shrinkwrap.json', 'xnpm-shrinkwrap.json', 'npm-shrinkwrapxjson', 'shrinkwrap.json', 'yarn.lock', '']) {
    assert.ok(!PM_CONFIG_FILE.test(base), base);
  }
});

test('SRC_DECLARATION matches any base name with a ".d." part, in any case (F5)', () => {
  for (const base of ['x.d.ts', 'x.D.ts', 'x.d.TS', 'x.d.css.ts', 'x.d.json.ts', 'a.b.d.ts', 'x.d.mts', 'x.d.cts', 'x.d.', '.d.ts', 'x.d.anything']) {
    assert.ok(SRC_DECLARATION.test(base), base);
  }
  for (const base of ['x.ts', 'd.ts', 'x.dts', 'x.d', 'xd.ts', 'x.ds.ts', 'x_d_ts', 'dd.ts', 'x.dd.ts', 'x.d_ts']) {
    assert.ok(!SRC_DECLARATION.test(base), base);
  }
});
