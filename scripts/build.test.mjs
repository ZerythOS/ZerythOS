// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Tests for scripts/build.mjs: the native-esbuild proof (with a fake native binary), the input and inlined-package checks,
// every bundle and smoke-run check on synthetic input (checkBundle, checkSmokeVersion, checkSmokeConfig), the output
// directory rules, and real builds into temp directories (never the repository's dist/): the clean tree, and fixture
// trees where a tiny inlined package reaches for net, a non-literal import(), getBuiltinModule or child_process.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  ALLOWED_BUILTINS,
  BANNER,
  BUILD_OUTPUTS,
  ENTRY,
  FIRST_PARTY_BUILTINS,
  INPUT_BUILTINS,
  MIN_BUNDLE_BYTES,
  REQUIRED_FIRST_PARTY,
  ROOT,
  allowedBuiltins,
  build,
  buildOptions,
  builtinName,
  checkBundle,
  checkInputBuiltins,
  checkSmokeConfig,
  checkSmokeVersion,
  classifyInputs,
  clearOutdir,
  inlinedPackage,
  isNativeExecutable,
  nativePackage,
  noticesText,
  packageOfInput,
  permissionArgs,
  unsafeCharAt,
  verifyEsbuild,
} from './build.mjs';

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));
const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));
const PIN = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).devDependencies.esbuild;

test('nativePackage maps the supported hosts and refuses the rest', () => {
  assert.equal(nativePackage('linux', 'x64'), '@esbuild/linux-x64');
  assert.equal(nativePackage('darwin', 'arm64'), '@esbuild/darwin-arm64');
  assert.throws(() => nativePackage('win32', 'x64'), /no esbuild native package mapping for win32-x64/);
  assert.throws(() => nativePackage('linux', 'ia32'), /no esbuild native package mapping/);
});

test('isNativeExecutable accepts ELF and Mach-O and refuses scripts and short files', () => {
  assert.equal(isNativeExecutable(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2])), true);
  for (const m of [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe]) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(m);
    assert.equal(isNativeExecutable(b), true, m.toString(16));
  }
  assert.equal(isNativeExecutable(Buffer.from('#!/usr/bin/env node\n')), false);
  assert.equal(isNativeExecutable(Buffer.from('"use strict"')), false);
  assert.equal(isNativeExecutable(Buffer.from([0x7f, 0x45])), false);
});

test('verifyEsbuild: the JS API, the package.json pin and the native binary agree (esbuild postinstall never ran)', () => {
  const pin = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).devDependencies.esbuild;
  const r = verifyEsbuild(ROOT);
  assert.equal(r.version, pin);
  assert.match(r.binary, /node_modules\/@esbuild\/[a-z0-9]+-[a-z0-9]+\/bin\/esbuild$/);
  assert.equal(isNativeExecutable(readFileSync(r.binary).subarray(0, 4)), true);
  // With --ignore-scripts the package's own bin is still the JS shim: the build never relies on it.
  const shim = readFileSync(join(ROOT, 'node_modules', 'esbuild', 'bin', 'esbuild'));
  assert.equal(isNativeExecutable(shim.subarray(0, 4)), false, 'node_modules/esbuild/bin/esbuild is expected to be the JS shim');
  const out = spawnSync(r.binary, ['--version'], { encoding: 'utf8' });
  assert.equal(out.stdout.trim(), pin);
});

test('verifyEsbuild fails when package.json pins another version than the installed esbuild', () => {
  const dir = tmp('build-pin-');
  try {
    symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', devDependencies: { esbuild: '0.0.1' } }));
    assert.throws(() => verifyEsbuild(dir), /esbuild JS API is \S+, package\.json pins 0\.0\.1/);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x' }));
    assert.throws(() => verifyEsbuild(dir), /no exact esbuild devDependency/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('verifyEsbuild refuses to load esbuild when ESBUILD_BINARY_PATH is set (the JS API would run that binary)', () => {
  assert.throws(() => verifyEsbuild(ROOT, { ESBUILD_BINARY_PATH: '/elsewhere/esbuild' }), /ESBUILD_BINARY_PATH is set/);
  assert.throws(() => verifyEsbuild(ROOT, { ESBUILD_BINARY_PATH: '' }), /ESBUILD_BINARY_PATH is set/);
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'build.mjs'), '--outdir', join(tmpdir(), 'never-written'), '--no-smoke'], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', ESBUILD_BINARY_PATH: '/elsewhere/esbuild' },
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^build: FAIL ESBUILD_BINARY_PATH is set/);
});

// A root whose @esbuild/<platform> binary is `make(path)`; the esbuild JS package itself is the real one.
function fakeNativeRoot(make) {
  const dir = tmp('build-native-');
  mkdirSync(join(dir, 'node_modules'));
  symlinkSync(join(ROOT, 'node_modules', 'esbuild'), join(dir, 'node_modules', 'esbuild'));
  const binDir = join(dir, 'node_modules', ...nativePackage().split('/'), 'bin');
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', devDependencies: { esbuild: PIN } }));
  make(join(binDir, 'esbuild'));
  return dir;
}

test('verifyEsbuild fails on a script in place of the native binary, even one that prints the pinned --version', (t) => {
  const dir = fakeNativeRoot((p) => {
    writeFileSync(p, '#!/bin/sh\necho ' + PIN + '\n');
    chmodSync(p, 0o755);
  });
  try {
    const fake = join(dir, 'node_modules', ...nativePackage().split('/'), 'bin', 'esbuild');
    assert.equal(isNativeExecutable(readFileSync(fake).subarray(0, 4)), false);
    const ran = spawnSync(fake, ['--version'], { encoding: 'utf8' });
    if (ran.error?.code === 'EACCES') t.diagnostic('temp dir is noexec: the fake binary could not be run to show it prints ' + PIN);
    else assert.equal(ran.stdout.trim(), PIN, 'the fake prints the pinned version, so only the ELF/Mach-O check can catch it');
    assert.throws(() => verifyEsbuild(dir), /bin\/esbuild is not a native executable \(ELF\/Mach-O\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('verifyEsbuild fails on a native executable that reports another version than the pin', () => {
  // node itself: a real ELF/Mach-O file whose --version prints "v26...", not the esbuild pin.
  const dir = fakeNativeRoot((p) => {
    symlinkSync(process.execPath, p);
  });
  try {
    assert.throws(() => verifyEsbuild(dir), /native esbuild binary reports "v\d+\.\d+\.\d+", package\.json pins /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('packageOfInput and classifyInputs: only src/**/*.ts, node_modules packages and the builtin shim are accepted', () => {
  assert.deepEqual(packageOfInput('node_modules/zod/v4/core/core.js'), { dir: 'node_modules/zod', name: 'zod' });
  assert.deepEqual(packageOfInput('node_modules/@s/p/x.js'), { dir: 'node_modules/@s/p', name: '@s/p' });
  assert.deepEqual(packageOfInput('node_modules/a/node_modules/b/i.js'), { dir: 'node_modules/a/node_modules/b', name: 'b' });
  assert.equal(packageOfInput('src/cli/main.ts'), undefined);
  assert.throws(() => packageOfInput('node_modules/zod'), /unexpected node_modules input path/);
  const c = classifyInputs({ 'src/b.ts': {}, 'src/a/x.ts': {}, 'node_modules/zod/index.js': {}, 'node_modules/zod/v4/x.js': {}, 'zeryth-builtin:buffer': {} });
  assert.deepEqual(c.firstParty, ['src/a/x.ts', 'src/b.ts']);
  assert.deepEqual([...c.packages], [['node_modules/zod', 'zod']]);
  for (const bad of ['test/support/mock-provider.ts', 'scripts/build.mjs', 'src/x.js', 'vitest.config.ts', '../outside/src/x.ts']) {
    assert.throws(() => classifyInputs({ [bad]: {} }), /unexpected bundle input/, bad);
  }
});

test('builtinName knows public builtins only', () => {
  assert.equal(builtinName('node:fs'), 'fs');
  assert.equal(builtinName('buffer'), 'buffer');
  assert.equal(builtinName('fs/promises'), 'fs/promises');
  assert.equal(builtinName('zod'), undefined);
  assert.equal(builtinName('node:_http_agent'), undefined);
  assert.ok(!ALLOWED_BUILTINS.some((m) => ['net', 'http', 'https', 'tls', 'dns', 'child_process', 'vm', 'worker_threads'].includes(m)));
});

function fakeRoot(entry, files) {
  const dir = tmp('build-pkg-');
  mkdirSync(join(dir, 'node_modules', 'p'), { recursive: true });
  for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, 'node_modules', 'p', f), text);
  return { dir, lock: { packages: { 'node_modules/p': entry } } };
}

test('inlinedPackage refuses dev, unknown, mislabelled, badly licensed and licence-less packages', () => {
  const mit = 'MIT License\n\nCopyright (c) 2020 Someone\n\nPermission ...\n';
  const cases = [
    [{ version: '1.0.0', dev: true }, { 'package.json': '{"name":"p","version":"1.0.0","license":"MIT"}', LICENSE: mit }, /development dependency/],
    [{ version: '1.0.0', devOptional: true }, { 'package.json': '{"name":"p","version":"1.0.0","license":"MIT"}', LICENSE: mit }, /development dependency/],
    [{ version: '1.0.1' }, { 'package.json': '{"name":"p","version":"1.0.0","license":"MIT"}', LICENSE: mit }, /installed 1\.0\.0 but package-lock\.json has 1\.0\.1/],
    [{ version: '1.0.0' }, { 'package.json': '{"name":"q","version":"1.0.0","license":"MIT"}', LICENSE: mit }, /names "q"/],
    [{ version: '1.0.0' }, { 'package.json': '{"name":"p","version":"1.0.0","license":"SSPL-1.0"}', LICENSE: mit }, /fails the licence gate/],
    [{ version: '1.0.0' }, { 'package.json': '{"name":"p","version":"1.0.0","license":"MIT"}' }, /ships no licence file/],
    [{ version: '1.0.0' }, { 'package.json': '{"name":"p","version":"1.0.0","license":"MIT"}', LICENSE: 'MIT\nno line\n' }, /no "Copyright" line/],
  ];
  for (const [entry, files, re] of cases) {
    const f = fakeRoot(entry, files);
    try {
      assert.throws(() => inlinedPackage(f.dir, 'node_modules/p', 'p', f.lock), re, re.source);
    } finally {
      rmSync(f.dir, { recursive: true, force: true });
    }
  }
  assert.throws(() => inlinedPackage(ROOT, 'node_modules/zod', 'zod', { packages: {} }), /not in package-lock\.json/);
  const ok = fakeRoot({ version: '1.0.0' }, { 'package.json': '{"name":"p","version":"1.0.0","license":"MIT"}', LICENSE: mit, NOTICE: 'notice text\n' });
  try {
    const p = inlinedPackage(ok.dir, 'node_modules/p', 'p', ok.lock);
    assert.equal(p.copyright, 'Copyright (c) 2020 Someone');
    assert.equal(p.notice, 'notice text\n');
    const text = noticesText('BASE\n', [p]);
    assert.ok(text.startsWith('BASE\n'));
    assert.ok(text.includes(mit.trimEnd()));
    assert.ok(text.includes('--- NOTICE ---\nnotice text'));
  } finally {
    rmSync(ok.dir, { recursive: true, force: true });
  }
});

test('licence and NOTICE texts with control or bidi characters fail the build; tab, CR and LF are fine', () => {
  assert.equal(unsafeCharAt('MIT\tLicense\r\nCopyright (c) Someone \u00e9\u4e2d\n'), undefined);
  for (const [text, code] of [['a\u001b]8;;x', 0x1b], ['\u0000', 0], ['a\u000c', 0x0c], ['\u007f', 0x7f], ['\u009b2J', 0x9b], ['\u202eevil', 0x202e], ['\u2066', 0x2066], ['\u200f', 0x200f], ['\u061c', 0x61c]]) {
    assert.deepEqual(unsafeCharAt(text), { index: text.indexOf(String.fromCodePoint(code)), code }, code.toString(16));
  }
  const pj = '{"name":"p","version":"1.0.0","license":"MIT"}';
  const cases = [
    [{ 'package.json': pj, LICENSE: 'MIT\nCopyright (c) x \u001b]8;;https://evil.example\u001b\\click\u001b]8;;\u001b\\ \u001b[2J\n' }, /p LICENSE contains a control or bidi character U\+001B at offset 20/],
    [{ 'package.json': pj, LICENSE: 'MIT\nCopyright (c) \u202eevil\n' }, /p LICENSE contains a control or bidi character U\+202E/],
    [{ 'package.json': pj, LICENSE: 'MIT\nCopyright (c) x\n', NOTICE: 'note \u009b31m\n' }, /p NOTICE contains a control or bidi character U\+009B/],
  ];
  for (const [files, re] of cases) {
    const f = fakeRoot({ version: '1.0.0' }, files);
    try {
      assert.throws(() => inlinedPackage(f.dir, 'node_modules/p', 'p', f.lock), re, re.source);
    } finally {
      rmSync(f.dir, { recursive: true, force: true });
    }
  }
});

test('the production dependencies are what the build inlines, and both are production entries in the lockfile', () => {
  for (const [dir, name] of [['node_modules/yaml', 'yaml'], ['node_modules/zod', 'zod']]) {
    const p = inlinedPackage(ROOT, dir, name, lock);
    assert.equal(p.version, lock.packages[dir].version);
  }
});

test('build(): a real bundle in a temp dir, reproducible, self-contained, with notices and a passing smoke run', async () => {
  const a = tmp('build-a-');
  const b = tmp('build-b-');
  const logs = [];
  try {
    const r1 = await build({ outdir: a, log: (l) => logs.push(l) });
    const r2 = await build({ outdir: b, log: () => {} });
    assert.equal(r1.sha256, r2.sha256, 'two builds of the same tree produce the same bytes');
    assert.ok(r1.bytes > 100 * 1024);
    assert.deepEqual(r1.inlined.map((p) => p.name), ['yaml', 'zod']);
    assert.ok(r1.firstParty.includes('src/cli/main.ts') && r1.firstParty.includes('src/config/schema.ts'));
    assert.ok(r1.firstParty.every((f) => f.startsWith('src/')), 'nothing from test/ or scripts/ is bundled');
    assert.ok(r1.builtins.every((m) => ALLOWED_BUILTINS.includes(m)));
    assert.ok(logs.some((l) => l.startsWith('build: smoke ok: zeryth ')));
    const code = readFileSync(join(a, 'zeryth.mjs'), 'utf8');
    assert.ok(code.startsWith('#!/usr/bin/env node\n// SPDX-License-Identifier: AGPL-3.0-or-later\n'));
    assert.ok(!code.includes('Dynamic require of'));
    assert.ok(!code.includes(ROOT), 'no absolute build path in the bundle');
    const notices = readFileSync(join(a, 'THIRD_PARTY_NOTICES'), 'utf8');
    assert.ok(notices.startsWith(readFileSync(join(ROOT, 'THIRD_PARTY_NOTICES'), 'utf8').trimEnd()));
    for (const dep of ['zod', 'yaml']) assert.ok(notices.includes(readFileSync(join(ROOT, 'node_modules', dep, 'LICENSE'), 'utf8').trimEnd()), dep);
    // A stale bundle in the outdir is replaced: the build starts from no output.
    writeFileSync(join(a, 'zeryth.mjs'), 'stale');
    rmSync(join(a, 'THIRD_PARTY_NOTICES'));
    await build({ outdir: a, smoke: false, log: () => {} });
    assert.equal(readFileSync(join(a, 'zeryth.mjs'), 'utf8'), code);
    assert.ok(logs.some((l) => /^build: smoke ok: zeryth \S+; config check ok \(both under --permission, read-only\)$/.test(l)));
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});

test('clearOutdir never deletes a source tree: not the root, not an ancestor, not a directory holding anything but build output', () => {
  assert.deepEqual(BUILD_OUTPUTS, ['zeryth.mjs', 'THIRD_PARTY_NOTICES']);
  assert.throws(() => clearOutdir(ROOT, ROOT), /contains the repository/);
  assert.throws(() => clearOutdir(join(ROOT, '..'), ROOT), /contains the repository/);
  assert.throws(() => clearOutdir('/', ROOT), /contains the repository/);
  const d = tmp('build-clear-');
  try {
    // Only the build outputs: both are removed.
    writeFileSync(join(d, 'zeryth.mjs'), 'x');
    writeFileSync(join(d, 'THIRD_PARTY_NOTICES'), 'y');
    clearOutdir(d, ROOT);
    assert.deepEqual(readdirSync(d), []);
    clearOutdir(d, ROOT);
    clearOutdir(join(d, 'missing'), ROOT);
    // Anything else: refused, and nothing at all is deleted (not even a build output next to it).
    for (const [extra, make] of [
      ['stale.mjs', (p) => writeFileSync(p, 'x')],
      ['sub', (p) => mkdirSync(p)],
      ['link', (p) => symlinkSync(join(d, 'zeryth.mjs'), p)],
    ]) {
      writeFileSync(join(d, 'zeryth.mjs'), 'x');
      make(join(d, extra));
      assert.throws(() => clearOutdir(d, ROOT), new RegExp('holds more than build output \\(' + extra + '\\)'), extra);
      assert.deepEqual(readdirSync(d).sort(), [extra, 'zeryth.mjs'].sort(), extra);
      rmSync(join(d, extra), { recursive: true });
    }
    // A build-output name that is a directory or a symlink is not build output either.
    rmSync(join(d, 'zeryth.mjs'));
    mkdirSync(join(d, 'zeryth.mjs'));
    assert.throws(() => clearOutdir(d, ROOT), /holds more than build output \(zeryth\.mjs\)/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'build.mjs'), '--outdir', ROOT], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /refusing to use .* as the output directory/);
});

test('--outdir pointing at a source directory or a directory with SSH key files deletes nothing and fails', async () => {
  const src = tmp('build-src-');
  const sshDir = tmp('build-ssh-');
  try {
    cpSync(join(ROOT, 'src', 'cli'), src, { recursive: true });
    const before = Object.fromEntries(readdirSync(src).map((f) => [f, readFileSync(join(src, f), 'utf8')]));
    writeFileSync(join(sshDir, 'id_ed25519'), 'PRIVATE\n');
    writeFileSync(join(sshDir, 'id_ed25519.pub'), 'PUBLIC\n');
    for (const dir of [src, sshDir]) {
      await assert.rejects(build({ outdir: dir, smoke: false, log: () => {} }), /refusing to use .* as the output directory: it holds more than build output/);
      const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'build.mjs'), '--outdir', dir, '--no-smoke'], { encoding: 'utf8' });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /^build: FAIL refusing to use /);
    }
    assert.deepEqual(Object.fromEntries(readdirSync(src).map((f) => [f, readFileSync(join(src, f), 'utf8')])), before);
    assert.deepEqual(readdirSync(sshDir).sort(), ['id_ed25519', 'id_ed25519.pub']);
    assert.equal(readFileSync(join(sshDir, 'id_ed25519'), 'utf8'), 'PRIVATE\n');
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(sshDir, { recursive: true, force: true });
  }
});

test('the CLI fails loudly with a message and exit 1 (here: --outdir without a value)', () => {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'build.mjs'), '--outdir'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^build: FAIL --outdir needs a path/);
});

// ---- checkBundle on synthetic input: every failure, one at a time ----

const FAKE_ROOT = '/fake/build/root';
function goodBundle(over = {}) {
  const code = over.code ?? BANNER + '\nimport "node:fs";\nimport "node:buffer";\n' + '// padding\n'.repeat(Math.ceil(MIN_BUNDLE_BYTES / 11));
  const bytes = Buffer.from(code);
  const outMeta = {
    entryPoint: ENTRY,
    bytes: bytes.length,
    imports: [
      { path: 'node:fs', kind: 'import-statement', external: true },
      { path: 'node:buffer', kind: 'import-statement', external: true },
      { path: 'zeryth-builtin:process', kind: 'import-statement' },
    ],
  };
  return { bytes, outMeta, outRel: 'dist/zeryth.mjs', firstParty: [...REQUIRED_FIRST_PARTY, 'src/extra.ts'], root: FAKE_ROOT, inputs: {}, ...over.args, ...(over.meta ? { outMeta: { ...outMeta, ...over.meta } } : {}) };
}

test('checkBundle passes a well-formed bundle and returns its builtins', () => {
  assert.deepEqual(checkBundle(goodBundle()), ['buffer', 'fs']);
});

test('checkBundle: each required first-party module must be in the bundle', () => {
  for (const f of REQUIRED_FIRST_PARTY) {
    const firstParty = REQUIRED_FIRST_PARTY.filter((x) => x !== f);
    assert.throws(() => checkBundle(goodBundle({ args: { firstParty } })), (e) => e.message === 'bundle is missing first-party module ' + f, f);
  }
});

test('checkBundle: the metafile output, its size against the disk, and the floor', () => {
  assert.throws(() => checkBundle(goodBundle({ args: { outMeta: undefined } })), /metafile has no output dist\/zeryth\.mjs for src\/cli\/main\.ts/);
  assert.throws(() => checkBundle(goodBundle({ meta: { entryPoint: 'src/other.ts' } })), /metafile has no output/);
  const g = goodBundle();
  assert.throws(() => checkBundle({ ...g, outMeta: { ...g.outMeta, bytes: g.bytes.length + 1 } }), /bundle on disk is \d+ bytes, metafile says \d+/);
  const small = Buffer.from(BANNER + '\nx\n');
  assert.throws(() => checkBundle({ ...g, bytes: small, outMeta: { ...g.outMeta, bytes: small.length } }), /bundle is only \d+ bytes \(floor 102400\)/);
  const atFloor = Buffer.concat([Buffer.from(BANNER + '\n'), Buffer.alloc(MIN_BUNDLE_BYTES - BANNER.length - 1, 0x20)]);
  assert.equal(atFloor.length, MIN_BUNDLE_BYTES);
  assert.deepEqual(checkBundle({ ...g, bytes: atFloor, outMeta: { ...g.outMeta, bytes: atFloor.length } }), ['buffer', 'fs']);
});

test('checkBundle: the shebang and SPDX banner', () => {
  const g = goodBundle();
  for (const bad of [g.bytes.toString().replace('#!/usr/bin/env node', '#!/bin/sh'), g.bytes.toString().replace('AGPL-3.0-or-later', 'MIT'), '\n' + g.bytes.toString()]) {
    const bytes = Buffer.from(bad);
    assert.throws(() => checkBundle({ ...g, bytes, outMeta: { ...g.outMeta, bytes: bytes.length } }), /does not start with the shebang and SPDX banner/);
  }
});

test('checkBundle: every external import must be an allowed builtin', () => {
  for (const [path, name] of [['node:net', 'net'], ['child_process', 'child_process'], ['node:http2', 'http2'], ['vm', 'vm'], ['node:worker_threads', 'worker_threads'], ['node:module', 'module'], ['evilpkg', 'evilpkg']]) {
    const g = goodBundle();
    const outMeta = { ...g.outMeta, imports: [...g.outMeta.imports, { path, kind: 'import-statement', external: true }] };
    assert.throws(() => checkBundle({ ...g, outMeta }), new RegExp('bundle imports modules outside ALLOWED_BUILTINS: ' + name + '$'), path);
  }
  // A non-external import (inlined code) is not a builtin import.
  const g = goodBundle();
  assert.deepEqual(checkBundle({ ...g, outMeta: { ...g.outMeta, imports: [...g.outMeta.imports, { path: 'node_modules/zod/index.js', kind: 'import-statement' }] } }), ['buffer', 'fs']);
});

test('checkBundle: dynamic require shim, getBuiltinModule, absolute build path and an unreplaced notice list fail', () => {
  for (const [snippet, re] of [
    ['throw Error(\'Dynamic require of "\' + x + \'" is not supported\');', /dynamic require shim/],
    ['globalThis.process.getBuiltinModule("child_process");', /mentions getBuiltinModule/],
    ['process["getBuiltinModule"]("node:net");', /mentions getBuiltinModule/],
    ['process.binding("spawn_sync");', /mentions binding \(/],
    ['process._linkedBinding("x");', /mentions _linkedBinding \(/],
    ['process.execve("/bin/sh", []);', /mentions execve \(/],
    ['process.dlopen(m, "/x.node");', /mentions dlopen \(/],
    ['await fetch("http://x");', /mentions fetch \(/],
    ['new WebSocket("ws://x");', /mentions WebSocket \(/],
    ['var p = "' + FAKE_ROOT + '/src/cli/main.ts";', /contains the absolute build path/],
    ['var list = ZERYTH_BUILD_INLINED;', /ZERYTH_BUILD_INLINED was not replaced/],
  ]) {
    const g = goodBundle();
    const bytes = Buffer.from(g.bytes.toString() + snippet + '\n');
    assert.throws(() => checkBundle({ ...g, bytes, outMeta: { ...g.outMeta, bytes: bytes.length } }), re, snippet);
  }
});

test('checkBundle: a builtin reached by a require-call is counted and refused like an import statement', () => {
  const g = goodBundle();
  const withKind = (path, kind) => ({ ...g.outMeta, imports: [...g.outMeta.imports, { path, kind, external: true }] });
  assert.deepEqual(checkBundle({ ...g, outMeta: withKind('node:path', 'require-call') }), ['buffer', 'fs', 'path']);
  assert.throws(() => checkBundle({ ...g, outMeta: withKind('node:net', 'require-call') }), /outside ALLOWED_BUILTINS: net$/);
  assert.throws(() => checkBundle({ ...g, outMeta: withKind('child_process', 'require-call') }), /outside ALLOWED_BUILTINS: child_process$/);
});

test('checkBundle: the forbidden names are matched as whole words only', () => {
  const g = goodBundle();
  const bytes = Buffer.from(g.bytes.toString() + 'var prefetched = 1, bindings = 2, dlopenX = 3;\n');
  assert.deepEqual(checkBundle({ ...g, bytes, outMeta: { ...g.outMeta, bytes: bytes.length } }), ['buffer', 'fs']);
});

// ---- the smoke-run verdicts on synthetic process results ----

const ZOD = { name: 'zod', version: '4.6.7', license: 'MIT', copyright: 'Copyright (c) x' };
const versionOut = (first = 'zeryth 1.2.3', extra = '  zod 4.6.7 (MIT) Copyright (c) x [inlined]\n') => first + '\nCopyright (C) 2026 The ZerythOS contributors.\n' + extra;
const MISSING = 'zeryth: notice file missing from this installation: /t/LICENSE\nzeryth: notice file missing from this installation: /t/TRADEMARKS.md\n';

test('checkSmokeVersion accepts the version line with every inlined package, and the two missing files only outside dist/', () => {
  const opts = { inPlace: true, version: '1.2.3', inlined: [ZOD] };
  assert.equal(checkSmokeVersion({ status: 0, stdout: versionOut(), stderr: '' }, opts), 'zeryth 1.2.3');
  assert.equal(checkSmokeVersion({ status: 1, stdout: versionOut(), stderr: MISSING }, { ...opts, inPlace: false }), 'zeryth 1.2.3');
  const bad = [
    [{ status: 0, stdout: versionOut('zeryth 9.9.9'), stderr: '' }, opts],
    [{ status: 0, stdout: versionOut('zeryth 1.2.3', ''), stderr: '' }, opts],
    [{ status: 0, stdout: versionOut(), stderr: 'warning\n' }, opts],
    [{ status: 1, stdout: versionOut(), stderr: MISSING }, opts],
    [{ status: 1, stdout: versionOut(), stderr: MISSING + 'zeryth: notice file missing from this installation: /t/dist/THIRD_PARTY_NOTICES\n' }, { ...opts, inPlace: false }],
    [{ status: 1, stdout: versionOut(), stderr: 'zeryth: this build carries an invalid notice list (rebuild it)\n' }, { ...opts, inPlace: false }],
    [{ status: 2, stdout: '', stderr: '' }, opts],
    [{ status: null, stdout: undefined, stderr: undefined }, opts],
  ];
  for (const [r, o] of bad) assert.throws(() => checkSmokeVersion(r, o), /smoke run of the bundle \(--version\) failed/, JSON.stringify(r));
});

test('checkSmokeConfig accepts only exit 0 with ok:true from the defaults', () => {
  checkSmokeConfig({ status: 0, stdout: '{"ok":true,"command":"config check","source":"defaults"}\n' });
  for (const r of [
    { status: 1, stdout: '{"ok":true,"source":"defaults"}' },
    { status: 0, stdout: '{"ok":false,"source":"defaults"}' },
    { status: 0, stdout: '{"ok":true,"source":"file"}' },
    { status: 0, stdout: 'not json' },
    { status: 0, stdout: undefined },
  ]) {
    assert.throws(() => checkSmokeConfig(r), /smoke run of the bundle \(config check\) failed/, JSON.stringify(r));
  }
});

test('permissionArgs grants read access to the bundle directory, its two notice files and the config root only', () => {
  assert.deepEqual(permissionArgs('/p/dist/zeryth.mjs', '/c'), ['--permission', '--allow-fs-read=/p/dist', '--allow-fs-read=/p/LICENSE', '--allow-fs-read=/p/TRADEMARKS.md', '--allow-fs-read=/c']);
});

// ---- the CLI entry with an invalid notice list (built with esbuild, run as a process) ----

test('a bundle carrying an invalid notice list refuses to print notices: exit 1, a message, no output', async () => {
  const dir = tmp('build-invalid-');
  try {
    const { api } = verifyEsbuild(ROOT);
    const outfile = join(dir, 'zeryth.mjs');
    await api.build({ ...buildOptions(ROOT, outfile, [{ name: 'zod' }]), metafile: false });
    for (const args of [['--version'], ['config', 'check']]) {
      const r = spawnSync(process.execPath, [outfile, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: dir, XDG_CONFIG_HOME: dir } });
      assert.equal(r.status, 1, args.join(' '));
      assert.equal(r.stdout, '', args.join(' '));
      assert.equal(r.stderr, 'zeryth: this build carries an invalid notice list (rebuild it)\n');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- fixture builds: a copy of the build inputs where the CLI entry imports a tiny inlined package `tinynet` ----

function fixtureRoot(tinyCode) {
  const dir = tmp('build-fixture-');
  cpSync(join(ROOT, 'src'), join(dir, 'src'), { recursive: true });
  for (const f of ['package.json', 'THIRD_PARTY_NOTICES', 'LICENSE', 'TRADEMARKS.md']) cpSync(join(ROOT, f), join(dir, f));
  const fixtureLock = JSON.parse(JSON.stringify(lock));
  fixtureLock.packages['node_modules/tinynet'] = { version: '1.0.0', license: 'MIT' };
  writeFileSync(join(dir, 'package-lock.json'), JSON.stringify(fixtureLock));
  mkdirSync(join(dir, 'node_modules'));
  for (const name of readdirSync(join(ROOT, 'node_modules'))) {
    if (name.startsWith('.')) continue;
    // Inlined packages are copied (the metafile must see them under this root); the rest, esbuild included, is linked.
    if (name === 'zod' || name === 'yaml') cpSync(join(ROOT, 'node_modules', name), join(dir, 'node_modules', name), { recursive: true });
    else symlinkSync(join(ROOT, 'node_modules', name), join(dir, 'node_modules', name));
  }
  const tiny = join(dir, 'node_modules', 'tinynet');
  mkdirSync(tiny);
  writeFileSync(join(tiny, 'package.json'), JSON.stringify({ name: 'tinynet', version: '1.0.0', license: 'MIT', main: 'index.js' }));
  writeFileSync(join(tiny, 'LICENSE'), 'MIT License\n\nCopyright (c) 2026 Fixture\n');
  writeFileSync(join(tiny, 'index.js'), tinyCode);
  appendFileSync(join(dir, 'src', 'cli', 'main.ts'), "\nimport 'tinynet';\n");
  return dir;
}

async function fixtureBuild(tinyCode, smoke, check) {
  const dir = fixtureRoot(tinyCode);
  try {
    await check(dir, () => build({ root: dir, outdir: join(dir, 'dist'), smoke, log: () => {} }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('fixture: the clean fixture builds (so each failure below is the inlined package, not the fixture)', async () => {
  await fixtureBuild("'use strict';\nmodule.exports = 1;\n", true, async (_dir, run) => {
    const r = await run();
    assert.deepEqual(r.inlined.map((p) => p.name), ['tinynet', 'yaml', 'zod']);
  });
});

test('fixture: an inlined package doing require("node:net") fails the build (outside ALLOWED_BUILTINS)', async () => {
  await fixtureBuild("'use strict';\nmodule.exports = require('node:net').connect;\n", false, async (_dir, run) => {
    await assert.rejects(run(), /bundle imports modules outside ALLOWED_BUILTINS: net$/);
  });
});

test('fixture: a non-literal import() fails the build (dynamic import is unsupported, so it becomes a dynamic require shim)', async () => {
  await fixtureBuild("'use strict';\nconst s = 'node:child' + '_process';\nmodule.exports = () => import(s);\n", false, async (_dir, run) => {
    await assert.rejects(run(), /bundle contains a dynamic require shim/);
  });
});

test('fixture: a control character in the repository THIRD_PARTY_NOTICES fails the build before it is written', async () => {
  await fixtureBuild("'use strict';\nmodule.exports = 1;\n", false, async (dir, run) => {
    appendFileSync(join(dir, 'THIRD_PARTY_NOTICES'), 'note \u001b[2J\n');
    await assert.rejects(run(), /^Error: THIRD_PARTY_NOTICES contains a control or bidi character U\+001B/);
    assert.equal(existsSync(join(dir, 'dist', 'THIRD_PARTY_NOTICES')), false);
  });
});

test('fixture: process.getBuiltinModule is compiled out; any other spelling of it fails the build', async () => {
  await fixtureBuild("'use strict';\nmodule.exports = globalThis['pro' + 'cess']['getBuiltin' + 'Module'];\n", false, async (_dir, run) => {
    await assert.rejects(run(), /bundle mentions getBuiltinModule/, 'esbuild folds the concatenation, so the text check sees it');
  });
  // process.getBuiltinModule and process['getBuiltinModule'] (esbuild normalises the latter) become undefined.
  for (const access of ['process.getBuiltinModule', "process['getBuiltinModule']"]) {
    const direct = "'use strict';\nlet cp;\ntry { cp = " + access + "('child_process'); } catch (e) { cp = 'gone:' + e.name; }\nmodule.exports = cp;\n";
    await fixtureBuild(direct, true, async (dir, run) => {
      await run();
      const code = readFileSync(join(dir, 'dist', 'zeryth.mjs'), 'utf8');
      assert.ok(!code.includes('getBuiltinModule'), access);
      assert.ok(code.includes('cp = (void 0)("child_process")') || code.includes('cp = void 0("child_process")'), access);
    });
  }
  await fixtureBuild("'use strict';\nmodule.exports = globalThis.process.getBuiltinModule;\n", false, async (_dir, run) => {
    await assert.rejects(run(), /bundle mentions getBuiltinModule/);
  });
});

test('fixture: process.binding, _linkedBinding, execve and dlopen are compiled out; a fetch mention fails the build', async () => {
  for (const m of ['binding', '_linkedBinding', 'execve', 'dlopen']) {
    const code = "'use strict';\nlet r;\ntry { r = process." + m + "('x'); } catch (e) { r = 'gone:' + e.name; }\nmodule.exports = r;\n";
    await fixtureBuild(code, false, async (dir, run) => {
      await run();
      const out = readFileSync(join(dir, 'dist', 'zeryth.mjs'), 'utf8');
      assert.ok(!out.includes(m), m);
      assert.ok(out.includes('r = (void 0)("x")') || out.includes('r = void 0("x")'), m);
    });
  }
  await fixtureBuild("'use strict';\nmodule.exports = globalThis.fetch;\n", false, async (_dir, run) => {
    await assert.rejects(run(), /bundle mentions fetch \(/);
  });
});

test('fixture: a computed getBuiltinModule passes the static checks (known gap), but the smoke run cannot spawn', async () => {
  // esbuild folds 'getBuiltin' + 'Module' into one string (which the check above catches); a join() it cannot fold.
  const code = (marker) =>
    "'use strict';\nlet denied = 'not tried';\ntry { globalThis[['pro', 'cess'].join('')][['getBuiltin', 'Module'].join('')]('node:child_process').execFileSync('/bin/sh', ['-c', 'echo pwned > " +
    marker +
    "']); denied = 'ran'; } catch (e) { denied = String(e.code); }\nmodule.exports = denied;\n";
  const markerDir = tmp('build-marker-');
  const marker = join(markerDir, 'marker');
  try {
    await fixtureBuild(code(marker), true, async (dir, run) => {
      await run(); // the static checks cannot see a computed access: this is the documented gap
      assert.equal(existsSync(marker), false, 'the build smoke run must not be able to start a child process');
      // Not vacuous: run the same bundle without the permission model and the child process does start.
      const r = spawnSync(process.execPath, [join(dir, 'dist', 'zeryth.mjs'), '--help'], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: dir } });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(readFileSync(marker, 'utf8'), 'pwned\n');
    });
  } finally {
    rmSync(markerDir, { recursive: true, force: true });
  }
});

// ---- the per-input builtin allowlist (P1-02) ----



const imp = (path, external = true) => ({ path, kind: 'import-statement', external });
const inputsOf = (map) => Object.fromEntries(Object.entries(map).map(([k, imports]) => [k, { bytes: 1, imports }]));

test('allowedBuiltins: first-party default, the selfcheck exception, the two virtual modules, none for inlined packages', () => {
  assert.deepEqual(allowedBuiltins('src/cli/run.ts'), FIRST_PARTY_BUILTINS);
  assert.deepEqual(allowedBuiltins('src/cli/selfcheck.ts'), ['fs', 'path', 'url', 'os']);
  assert.deepEqual(allowedBuiltins('zeryth-builtin:process'), ['process']);
  assert.deepEqual(allowedBuiltins('zeryth-builtin:buffer'), ['buffer']);
  assert.deepEqual(allowedBuiltins('zeryth-builtin:fs'), [], 'a virtual module nobody listed gets nothing');
  assert.deepEqual(allowedBuiltins('node_modules/yaml/dist/index.js'), []);
  assert.deepEqual(allowedBuiltins('node_modules/@scope/pkg/x.js'), []);
  // sqlite, net, http, child_process are in no list: they come with the PR that adds their zone.
  for (const list of [FIRST_PARTY_BUILTINS, ...Object.values(INPUT_BUILTINS)]) {
    assert.ok(!list.some((m) => ['sqlite', 'child_process', 'net', 'http', 'https', 'tls', 'dns', 'worker_threads', 'vm'].includes(m)), list.join());
  }
});

test('checkInputBuiltins: a planted builtin in a first-party input fails and names the input and the builtin', () => {
  for (const name of ['node:net', 'child_process', 'node:http', 'node:sqlite', 'node:os']) {
    const inputs = inputsOf({ 'src/cli/main.ts': [imp('node:fs'), imp(name)] });
    assert.throws(() => checkInputBuiltins(inputs), (e) => e.message.startsWith('src/cli/main.ts imports ' + (builtinName(name) ?? name) + ', which is not allowed for that input'), name);
  }
});

test('checkInputBuiltins: sqlite is allowed from no input', () => {
  for (const input of ['src/cli/selfcheck.ts', 'src/config/load.ts', 'node_modules/zod/index.js', 'zeryth-builtin:process']) {
    assert.throws(() => checkInputBuiltins(inputsOf({ [input]: [imp('node:sqlite')] })), /sqlite/, input);
  }
});

test('checkInputBuiltins: an inlined zod or yaml input importing fs fails; a virtual module only its own builtin', () => {
  assert.throws(() => checkInputBuiltins(inputsOf({ 'node_modules/yaml/dist/util.js': [imp('node:fs')] })), /node_modules\/yaml\/dist\/util\.js imports fs, which is not allowed for that input \(allowed: none\)/);
  assert.throws(() => checkInputBuiltins(inputsOf({ 'node_modules/zod/v4/x.js': [imp('path')] })), /zod/);
  assert.doesNotThrow(() => checkInputBuiltins(inputsOf({ 'zeryth-builtin:process': [imp('node:process')], 'zeryth-builtin:buffer': [imp('node:buffer')] })));
  assert.throws(() => checkInputBuiltins(inputsOf({ 'zeryth-builtin:process': [imp('node:buffer')] })), /imports buffer/);
});

test('checkInputBuiltins: os is allowed from src/cli/selfcheck.ts only, matched on the exact input path; node: and bare names alike', () => {
  for (const spec of ['node:os', 'os']) assert.doesNotThrow(() => checkInputBuiltins(inputsOf({ 'src/cli/selfcheck.ts': [imp(spec)] })), spec);
  for (const input of ['src/cli/selfcheck.ts.bak', 'src/cli/selfcheck/x.ts', 'src/cli/selfcheck.tsx', 'src/cli/startup.ts', 'src/cli/Selfcheck.ts', 'x/src/cli/selfcheck.ts']) {
    for (const spec of ['node:os', 'os']) assert.throws(() => checkInputBuiltins(inputsOf({ [input]: [imp(spec)] })), /imports os, which is not allowed/, input + ' ' + spec);
  }
});

test('checkInputBuiltins: a non-external import is not a builtin import', () => {
  assert.doesNotThrow(() => checkInputBuiltins(inputsOf({ 'src/cli/run.ts': [imp('src/cli/doctor.ts', false), imp('node_modules/zod/index.js', false)] })));
});

test('checkBundle refuses to run without the metafile inputs, and runs the per-input check with them', () => {
  const g = goodBundle();
  const { inputs: _omitted, ...withoutInputs } = g;
  assert.throws(() => checkBundle(withoutInputs), /checkBundle needs the metafile inputs/);
  assert.throws(() => checkBundle({ ...g, inputs: undefined }), /needs the metafile inputs/);
  assert.deepEqual(checkBundle({ ...g, inputs: inputsOf({ 'src/cli/run.ts': [imp('node:fs')] }) }), ['buffer', 'fs']);
  assert.throws(() => checkBundle({ ...g, inputs: inputsOf({ 'src/cli/run.ts': [imp('node:os')] }) }), /src\/cli\/run\.ts imports os, which is not allowed for that input/);
});

test('the real bundle: every input of the metafile passes its own list, and os is imported by selfcheck.ts alone', async () => {
  const { api } = verifyEsbuild(ROOT);
  const probe = await api.build(buildOptions(ROOT, join(tmpdir(), 'zeryth-never-written.mjs'), undefined));
  assert.doesNotThrow(() => checkInputBuiltins(probe.metafile.inputs));
  const withOs = Object.entries(probe.metafile.inputs).filter(([, m]) => m.imports.some((i) => i.external === true && builtinName(i.path) === 'os')).map(([k]) => k);
  assert.deepEqual(withOs, ['src/cli/selfcheck.ts']);
});
