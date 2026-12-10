// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Builds the `zeryth` binary: src/cli/main.ts bundled by esbuild into dist/zeryth.mjs, plus dist/THIRD_PARTY_NOTICES
// (atlas-redesign 8.2 P0, 8.6 "build" job). Fails loudly; a run that produces nothing, or something unexpected, exits 1.
//
// Proof that the real bundler ran (CI installs with --ignore-scripts, so esbuild's postinstall never runs and
// node_modules/esbuild/bin/esbuild stays a JS shim):
//   - the esbuild JS API version, the version pinned in package.json devDependencies and the version printed by the
//     platform's native binary (@esbuild/<platform>-<arch>/bin/esbuild, checked to be an ELF or Mach-O file, not a
//     script) must all be the same;
//   - dist/ is deleted first, so a stale bundle can never pass; afterwards the output must exist, be larger than a floor,
//     start with the shebang and the SPDX header, and the metafile must list the entry point, every first-party module
//     it reaches and the inlined third-party packages;
//   - the bundle is run (`--version` must print "zeryth <package.json version>" and every inlined package; `config check`
//     against an empty temp config root must succeed, which runs the inlined yaml and zod).
//
// Inlined third-party code: every node_modules package in the metafile must be a production dependency in
// package-lock.json (a devDependency would ship without the licence gate having seen it), pass the licence gate's SPDX
// check and carry a licence file. Its licence text is appended verbatim to dist/THIRD_PARTY_NOTICES, and the list
// (name, version, licence, copyright line) is compiled into the bundle for `zeryth --version`.
//
// Node builtins required from CommonJS dependencies: yaml's Node build calls require('process') and require('buffer').
// In an ESM bundle esbuild turns such a call into a __require() shim that throws "Dynamic require ... is not supported"
// at run time. Each one is served instead as a virtual module that re-exports the builtin through a static ESM import
// (export * and default), so the bundle imports it at load time like any first-party import. A dynamic require left in
// the output fails the build.
//
// What the builtin allowlist covers, and what it does not (I1, A-24 for the shipped artifact; the lint covers
// first-party source only). Every builtin the bundle imports with a static import or a literal require() must be in
// ALLOWED_BUILTINS: a dependency (or a first-party module) that adds such an import of net, http, child_process, vm and
// so on fails the build until the list is changed on purpose. Since P1-02 the list is also per input (INPUT_BUILTINS): a
// builtin that is allowed somewhere is not allowed everywhere. First-party source gets fs, path and url; the one file that
// needs the temp directory (src/cli/selfcheck.ts) also gets os; the two virtual inputs that stand for yaml's require('process')
// and require('buffer') get exactly those; inlined packages get none. The key is the exact input path, no glob. Two cheap layers on top: esbuild is told that dynamic
// import() is unsupported, so a non-literal import() becomes a dynamic require shim and fails the build; and
// process.getBuiltinModule, process.binding, process._linkedBinding, process.execve and process.dlopen are defined as
// undefined (each reaches child processes or native code without any import), and any mention of those names, of
// "fetch" or of "WebSocket" left in the output fails the build (word-boundary text check in checkBundle). NOT covered:
// computed property access such as globalThis['pro' + 'cess'][['getBuiltin', 'Module'].join('')](...) (esbuild folds
// only literal + literal), and globals reached under another name: those reach the network or child processes without
// any import, and no static check of the bundle can see them. The runtime answer is Node's permission model: the
// build's smoke run and the e2e run the bundle with --permission and read access only (no network, child processes,
// workers, addons or writes); runtime enforcement for the shipped binary itself is P1.
//
// Environment: ESBUILD_BINARY_PATH makes esbuild's JS API run another binary than the one checked here, so the build
// refuses to start when it is set.
//
// The output directory: only the two build outputs (zeryth.mjs, THIRD_PARTY_NOTICES) are ever deleted, and only when the
// directory holds nothing else; a directory with any other entry, or the repository root or one of its ancestors, is
// refused before anything is deleted.
//
// Usage: node scripts/build.mjs [--outdir <dir>] [--no-smoke]   (default outdir: <repo>/dist)
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { builtinModules, createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate } from './licence-gate.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '..');
export const ENTRY = 'src/cli/main.ts';
export const BIN_NAME = 'zeryth.mjs';
export const NOTICES_NAME = 'THIRD_PARTY_NOTICES';
// The bundle with zod and yaml inlined is about 1 MB. Far below this means something was left out.
export const MIN_BUNDLE_BYTES = 100 * 1024;
export const BANNER = '#!/usr/bin/env node\n// SPDX-License-Identifier: AGPL-3.0-or-later\n// SPDX-FileCopyrightText: 2026 The ZerythOS contributors';
const VIRTUAL_NS = 'zeryth-builtin';
// Builtins the bundle may import (bare names): the union of the per-input lists below.
export const ALLOWED_BUILTINS = ['buffer', 'fs', 'os', 'path', 'process', 'url'];
// What each kind of input may import. First-party source by default; an entry here is a decision, made in the PR that adds
// the zone (sqlite with the ledger, net with the provider client), never a loosening of the default.
export const FIRST_PARTY_BUILTINS = ['fs', 'path', 'url'];
export const INPUT_BUILTINS = {
  'src/cli/selfcheck.ts': [...FIRST_PARTY_BUILTINS, 'os'],
  [VIRTUAL_NS + ':process']: ['process'],
  [VIRTUAL_NS + ':buffer']: ['buffer'],
};
// process members that reach child processes, native code or other builtins without an import: compiled out.
export const UNDEFINED_PROCESS_MEMBERS = ['getBuiltinModule', 'binding', '_linkedBinding', 'execve', 'dlopen'];
// Names that must not appear in the bundle at all (word-boundary match; the clean bundle has no hit), with the reason.
// getBuiltinModule is checked separately, as a plain substring.
const FORBIDDEN_WHY = {
  binding: 'process.binding reaches internal bindings such as spawn_sync without an import',
  _linkedBinding: 'process._linkedBinding loads a linked native binding without an import',
  execve: 'process.execve replaces the process image without an import',
  dlopen: 'process.dlopen loads native code without an import',
  fetch: 'the fetch global opens network connections without an import',
  WebSocket: 'the WebSocket global opens network connections without an import',
};
const FORBIDDEN_NAMES = Object.keys(FORBIDDEN_WHY);
const BUILTINS = new Set(builtinModules.filter((m) => !m.startsWith('_')));
// "node:fs" and "fs" -> "fs"; undefined for anything that is not a public builtin.
export function builtinName(spec) {
  const bare = spec.startsWith('node:') ? spec.slice(5) : spec;
  return BUILTINS.has(bare) ? bare : undefined;
}

// The builtins one input may import: its exact entry in INPUT_BUILTINS, else none for an inlined package or an unknown
// virtual module, else the first-party default.
export function allowedBuiltins(input) {
  if (Object.hasOwn(INPUT_BUILTINS, input)) return INPUT_BUILTINS[input];
  if (input.startsWith(VIRTUAL_NS + ':') || packageOfInput(input) !== undefined) return [];
  return FIRST_PARTY_BUILTINS;
}

// Every external builtin import of every input against that input's list. `inputs` is the metafile's `inputs`.
export function checkInputBuiltins(inputs) {
  for (const [input, meta] of Object.entries(inputs)) {
    const allowed = allowedBuiltins(input);
    for (const imp of meta.imports ?? []) {
      // `<runtime>` is how esbuild records an import() whose argument it cannot see: checkBundle refuses the shim it becomes.
      if (imp.external !== true || imp.path === '<runtime>') continue;
      const name = builtinName(imp.path) ?? imp.path;
      if (!allowed.includes(name)) fail(input + ' imports ' + name + ', which is not allowed for that input (allowed: ' + (allowed.join(', ') || 'none') + ')');
    }
  }
}
const LICENCE_FILES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'LICENCE.md', 'LICENCE.txt', 'COPYING'];
// The first-party modules the bundle must contain (a subset: the metafile check fails if any is missing).
export const REQUIRED_FIRST_PARTY = ['src/cli/main.ts', 'src/cli/run.ts', 'src/cli/notices.ts', 'src/config/load.ts', 'src/config/schema.ts', 'src/version.ts'];

class BuildError extends Error {}
const fail = (msg) => {
  throw new BuildError(msg);
};
const posix = (p) => p.split(sep).join('/');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

// The npm package esbuild loads its native binary from (same mapping as esbuild's own lib/main.js for these hosts).
export function nativePackage(platform = process.platform, arch = process.arch) {
  const known = { 'linux-x64': 1, 'linux-arm64': 1, 'darwin-x64': 1, 'darwin-arm64': 1 };
  const key = platform + '-' + arch;
  if (known[key] !== 1) fail('no esbuild native package mapping for ' + key + ' (supported: ' + Object.keys(known).join(', ') + ')');
  return '@esbuild/' + key;
}

// ELF (\x7fELF) or Mach-O (any of the four magic numbers). A JS shim starts with "#!" and fails this.
export function isNativeExecutable(head) {
  if (head.length < 4) return false;
  if (head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) return true;
  const m = head.readUInt32BE(0);
  return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(m);
}

function fileHead(path, n) {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(n);
    const got = readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

// Returns { version, binary } after checking that the JS API, package.json and the native binary agree. Refuses to
// load esbuild at all when ESBUILD_BINARY_PATH is set (the JS API would then run that binary, not the one checked here).
export function verifyEsbuild(root = ROOT, env = process.env) {
  if (env.ESBUILD_BINARY_PATH !== undefined) fail('ESBUILD_BINARY_PATH is set: esbuild would run that binary instead of the verified @esbuild/<platform> one; unset it');
  const require = createRequire(join(root, 'package.json'));
  const pinned = readJson(join(root, 'package.json')).devDependencies?.esbuild;
  if (typeof pinned !== 'string') fail('package.json has no exact esbuild devDependency');
  const apiPath = require.resolve('esbuild');
  const api = require(apiPath);
  if (api.version !== pinned) fail('esbuild JS API is ' + String(api.version) + ', package.json pins ' + pinned);
  const binary = require.resolve(nativePackage() + '/bin/esbuild');
  if (!isNativeExecutable(fileHead(binary, 4))) fail(binary + ' is not a native executable (ELF/Mach-O)');
  const r = spawnSync(binary, ['--version'], { encoding: 'utf8', timeout: 30_000 });
  if (r.error !== undefined) fail('could not run the native esbuild binary: ' + String(r.error));
  if (r.status !== 0) fail('native esbuild --version exited ' + String(r.status) + ' (signal ' + String(r.signal) + ')');
  if (r.stdout.trim() !== pinned) fail('native esbuild binary reports ' + JSON.stringify(r.stdout.trim()) + ', package.json pins ' + pinned);
  return { api, version: pinned, binary };
}

// "node_modules/@s/p/x.js" -> { dir: "node_modules/@s/p", name: "@s/p" }; the last node_modules segment wins.
export function packageOfInput(input) {
  const parts = posix(input).split('/');
  const i = parts.lastIndexOf('node_modules');
  if (i < 0) return undefined;
  const scoped = parts[i + 1]?.startsWith('@') === true;
  const n = scoped ? 2 : 1;
  if (parts.length < i + 1 + n + 1) fail('unexpected node_modules input path: ' + input);
  return { dir: parts.slice(0, i + 1 + n).join('/'), name: parts.slice(i + 1, i + 1 + n).join('/') };
}

// Every input of the metafile must be first-party under src/, a package under node_modules, or the virtual module.
// Returns { firstParty, packages: Map(dir -> name) }.
export function classifyInputs(inputs) {
  const firstParty = [];
  const packages = new Map();
  for (const input of Object.keys(inputs)) {
    if (input.startsWith(VIRTUAL_NS + ':')) continue;
    const pkg = packageOfInput(input);
    if (pkg !== undefined) packages.set(pkg.dir, pkg.name);
    else if (/^src\/.+\.ts$/.test(input)) firstParty.push(input);
    else fail('unexpected bundle input outside src/ and node_modules/: ' + input);
  }
  return { firstParty: firstParty.sort(), packages };
}

// Text copied verbatim into dist/THIRD_PARTY_NOTICES must not carry terminal control sequences or bidi overrides: C0
// and C1 control characters other than tab, newline and carriage return, DEL, and the bidi embedding, override, isolate
// and mark characters fail the build. Returns the first such character (offset in UTF-16 units) or undefined.
export function unsafeCharAt(text) {
  let i = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    const control = (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) || (c >= 0x7f && c <= 0x9f);
    const bidi = c === 0x061c || c === 0x200e || c === 0x200f || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
    if (control || bidi) return { index: i, code: c };
    i += ch.length;
  }
  return undefined;
}

export function assertPlainText(label, text) {
  const bad = unsafeCharAt(text);
  if (bad !== undefined) fail(label + ' contains a control or bidi character U+' + bad.code.toString(16).toUpperCase().padStart(4, '0') + ' at offset ' + String(bad.index) + ': it would be shipped raw in ' + NOTICES_NAME);
}

// The facts about one inlined package, checked against the lockfile and the licence gate.
export function inlinedPackage(root, dir, name, lock) {
  const entry = lock.packages?.[dir];
  if (entry === undefined) fail(name + ' (' + dir + ') is inlined but not in package-lock.json');
  if (entry.dev === true || entry.devOptional === true) fail(name + ' is inlined but is a development dependency: the production licence gate and audit never see it');
  const pj = readJson(join(root, dir, 'package.json'));
  if (pj.name !== name) fail(dir + '/package.json names ' + JSON.stringify(pj.name));
  if (pj.version !== entry.version) fail(name + ' installed ' + String(pj.version) + ' but package-lock.json has ' + String(entry.version));
  const license = typeof pj.license === 'string' ? pj.license : entry.license;
  const verdict = evaluate(license);
  if (!verdict.ok) fail(name + ': licence ' + JSON.stringify(license) + ' fails the licence gate (' + String(verdict.why) + ')');
  const licenceFile = LICENCE_FILES.find((f) => existsSync(join(root, dir, f)));
  if (licenceFile === undefined) fail(name + ' is inlined but ships no licence file (' + LICENCE_FILES.join(', ') + ')');
  const text = readFileSync(join(root, dir, licenceFile), 'utf8');
  assertPlainText(name + ' ' + licenceFile, text);
  const copyright = text.split('\n').map((l) => l.trim()).find((l) => /^copyright\b/i.test(l));
  if (copyright === undefined) fail(name + ': no "Copyright" line in ' + licenceFile);
  const notice = existsSync(join(root, dir, 'NOTICE')) ? readFileSync(join(root, dir, 'NOTICE'), 'utf8') : undefined;
  if (notice !== undefined) assertPlainText(name + ' NOTICE', notice);
  return { name, version: pj.version, license, copyright, licenceFile, text, notice };
}

export function noticesText(base, pkgs) {
  const out = [base.trimEnd(), '', '', 'Inlined third-party packages (generated by the build)', '-----------------------------------------------------', ''];
  out.push('The packages below are compiled into dist/' + BIN_NAME + '. Each licence text is reproduced verbatim');
  out.push('from the package as installed from package-lock.json.');
  for (const p of pkgs) {
    out.push('', '', p.name + ' ' + p.version + ' (' + p.license + ')', 'https://www.npmjs.com/package/' + p.name + '/v/' + p.version, '', '--- ' + p.licenceFile + ' ---', p.text.trimEnd());
    if (p.notice !== undefined) out.push('', '--- NOTICE ---', p.notice.trimEnd());
  }
  return out.join('\n') + '\n';
}

// The esbuild options. `inlined` is the list compiled into the bundle (undefined for the discovery pass).
export function buildOptions(root, outfile, inlined) {
  return {
    absWorkingDir: root,
    entryPoints: [ENTRY],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node26',
    minify: false,
    sourcemap: false,
    legalComments: 'eof',
    charset: 'utf8',
    metafile: true,
    write: inlined !== undefined,
    logLevel: 'silent',
    banner: { js: BANNER },
    // A non-literal import() is not supported, so esbuild emits a dynamic require shim for it, which checkBundle refuses.
    supported: { 'dynamic-import': false },
    define: { ...Object.fromEntries(UNDEFINED_PROCESS_MEMBERS.map((m) => ['process.' + m, 'undefined'])), ...(inlined === undefined ? {} : { ZERYTH_BUILD_INLINED: JSON.stringify(JSON.stringify(inlined)) }) },
    plugins: [
      {
        name: 'zeryth-builtin-require',
        setup(b) {
          b.onResolve({ filter: /^[a-z_:/]+$/ }, (args) => {
            if (args.kind !== 'require-call') return undefined;
            const name = builtinName(args.path);
            return name === undefined ? undefined : { path: name, namespace: VIRTUAL_NS };
          });
          b.onLoad({ filter: /^[a-z_/]+$/, namespace: VIRTUAL_NS }, (args) => {
            const spec = JSON.stringify('node:' + args.path);
            return { contents: 'export * from ' + spec + ';\nexport { default } from ' + spec + ';\n', loader: 'js' };
          });
        },
      },
    ],
  };
}

// The verdict on the `--version` smoke run. Outside <root>/dist there is no LICENSE/TRADEMARKS.md next to the bundle, so
// there --version may exit 1 with exactly those two "missing" lines and nothing else.
export function checkSmokeVersion(v, { inPlace, version, inlined }) {
  const lines = (v.stdout ?? '').split('\n');
  const stderr = (v.stderr ?? '').split('\n').filter(Boolean);
  const outsideMissing = !inPlace && v.status === 1 && stderr.length === 2 && stderr.every((l) => /^zeryth: notice file missing from this installation: .*\/(LICENSE|TRADEMARKS\.md)$/.test(l));
  const wantInlined = inlined.map((p) => '  ' + p.name + ' ' + p.version + ' (');
  if ((v.status !== 0 && !outsideMissing) || (v.status === 0 && stderr.length > 0) || lines[0] !== 'zeryth ' + version || !wantInlined.every((w) => lines.some((l) => l.startsWith(w)))) {
    fail('smoke run of the bundle (--version) failed: exit ' + String(v.status) + ', stdout ' + JSON.stringify((v.stdout ?? '').slice(0, 800)) + ', stderr ' + JSON.stringify((v.stderr ?? '').slice(0, 500)));
  }
  return lines[0];
}

// The verdict on the `config check` smoke run against an empty config root: the defaults, loaded through yaml and zod.
export function checkSmokeConfig(c) {
  let parsed;
  try {
    parsed = JSON.parse(c.stdout ?? '');
  } catch {
    parsed = undefined;
  }
  if (c.status !== 0 || parsed?.ok !== true || parsed?.source !== 'defaults') {
    fail('smoke run of the bundle (config check) failed: exit ' + String(c.status) + ', stdout ' + JSON.stringify((c.stdout ?? '').slice(0, 500)) + ', stderr ' + JSON.stringify((c.stderr ?? '').slice(0, 500)));
  }
}

// Node's permission model for running the bundle: read access to the bundle's directory, the two notice files it looks
// for next to it, and the temp directory that holds the smoke run's home, config root and working directory; nothing else
// (no network, child processes, workers, addons or writes). This is a direct run, not the launcher's: the bundle's own
// self-check accepts it because no write grant is wider than the launcher's.
export function permissionArgs(outfile, readRoot) {
  const pkgDir = resolve(dirname(outfile), '..');
  return ['--permission', '--allow-fs-read=' + dirname(outfile), '--allow-fs-read=' + join(pkgDir, 'LICENSE'), '--allow-fs-read=' + join(pkgDir, 'TRADEMARKS.md'), '--allow-fs-read=' + readRoot];
}

// Runs the bundle twice under the permission model: `--version` (version line, the compiled-in notice list) and
// `config check` against an empty temp config root (yaml and zod run).
function smokeRun(outfile, inPlace, version, inlined) {
  const tmpRoot = realpathSync(mkdtempSync(join(tmpdir(), 'zeryth-build-smoke-')));
  try {
    // The home, the config directory and the working directory are three directories of their own: the working directory
    // may not be the home directory or hold a root. The bundle is run from a copy in a package directory of its own next
    // to them (with the notice files it looks for): its self-check refuses an installation that contains a write root, and
    // the real dist/ may sit in a tree that contains the temp directory (the e2e work directory is under <repo>/.tmp).
    for (const d of ['home', 'config', 'cwd']) mkdirSync(join(tmpRoot, d), { mode: 0o700 });
    const pkgDir = resolve(dirname(outfile), '..');
    const bundle = join(tmpRoot, 'pkg', 'dist', BIN_NAME);
    mkdirSync(dirname(bundle), { recursive: true });
    copyFileSync(outfile, bundle);
    copyFileSync(join(dirname(outfile), NOTICES_NAME), join(dirname(bundle), NOTICES_NAME));
    if (inPlace) for (const f of ['LICENSE', 'TRADEMARKS.md']) copyFileSync(join(pkgDir, f), join(tmpRoot, 'pkg', f));
    const env = { PATH: process.env.PATH ?? '', HOME: join(tmpRoot, 'home'), XDG_CONFIG_HOME: join(tmpRoot, 'config') };
    const node = (args) => spawnSync(process.execPath, [...permissionArgs(bundle, tmpRoot), bundle, ...args], { encoding: 'utf8', timeout: 30_000, cwd: join(tmpRoot, 'cwd'), env });
    const first = checkSmokeVersion(node(['--version']), { inPlace, version, inlined });
    checkSmokeConfig(node(['config', 'check']));
    return first + '; config check ok (both under --permission, read-only)';
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

export const BUILD_OUTPUTS = [BIN_NAME, NOTICES_NAME];

// Removes the previous build output so a stale bundle can never pass. The directory may hold only the build outputs
// (regular files named zeryth.mjs or THIRD_PARTY_NOTICES); anything else (a source file, a key, a subdirectory, a
// symlink) makes it refuse before deleting anything, and so does the repository root or one of its ancestors. Only the
// known output names are ever deleted.
export function clearOutdir(outdir, root) {
  const out = resolve(outdir);
  const r = resolve(root);
  if (out === r || r.startsWith(out.endsWith(sep) ? out : out + sep)) fail('refusing to use ' + out + ' as the output directory: it contains the repository');
  let entries;
  try {
    entries = readdirSync(out, { withFileTypes: true });
  } catch (e) {
    if (e?.code === 'ENOENT') return;
    throw e;
  }
  const other = entries.filter((e) => !(e.isFile() && BUILD_OUTPUTS.includes(e.name)));
  if (other.length > 0) {
    fail('refusing to use ' + out + ' as the output directory: it holds more than build output (' + other.map((e) => e.name).sort().slice(0, 5).join(', ') + '); only ' + BUILD_OUTPUTS.join(' and ') + ' are replaced, so use an empty or new directory');
  }
  for (const name of BUILD_OUTPUTS) rmSync(join(out, name), { force: true });
}

// Every check on the finished bundle, on plain data (exported for the tests): the first-party modules it must contain,
// the output entry in the metafile, the bytes on disk against the metafile and the size floor, the banner, the builtin
// allowlist, no dynamic require shim, no getBuiltinModule/binding/execve/dlopen/fetch/WebSocket, no absolute build path, the notice list replaced. Returns the
// sorted builtins the bundle imports.
export function checkBundle({ bytes, outMeta, outRel, firstParty, root, inputs }) {
  if (inputs === undefined || inputs === null || typeof inputs !== 'object') fail('checkBundle needs the metafile inputs (the per-input builtin check cannot be skipped)');
  for (const f of REQUIRED_FIRST_PARTY) if (!firstParty.includes(f)) fail('bundle is missing first-party module ' + f);
  if (outMeta === undefined || outMeta.entryPoint !== ENTRY) fail('metafile has no output ' + outRel + ' for ' + ENTRY);
  if (bytes.length !== outMeta.bytes) fail('bundle on disk is ' + String(bytes.length) + ' bytes, metafile says ' + String(outMeta.bytes));
  if (bytes.length < MIN_BUNDLE_BYTES) fail('bundle is only ' + String(bytes.length) + ' bytes (floor ' + String(MIN_BUNDLE_BYTES) + ')');
  const code = bytes.toString('utf8');
  if (!code.startsWith(BANNER + '\n')) fail('bundle does not start with the shebang and SPDX banner');
  const builtins = [...new Set((outMeta.imports ?? []).filter((i) => i.external === true).map((i) => builtinName(i.path) ?? i.path))].sort();
  const stray = builtins.filter((m) => !ALLOWED_BUILTINS.includes(m));
  if (stray.length > 0) fail('bundle imports modules outside ALLOWED_BUILTINS: ' + stray.join(', '));
  checkInputBuiltins(inputs);
  if (code.includes('Dynamic require of')) fail('bundle contains a dynamic require shim (a CommonJS require or a non-literal import() the allowlist cannot see)');
  if (code.includes('getBuiltinModule')) fail('bundle mentions getBuiltinModule (a builtin loaded without an import, past the allowlist)');
  for (const name of FORBIDDEN_NAMES) {
    if (new RegExp('\\b' + name + '\\b').test(code)) fail('bundle mentions ' + name + ' (' + FORBIDDEN_WHY[name] + ')');
  }
  if (code.includes(root)) fail('bundle contains the absolute build path');
  if (code.includes('ZERYTH_BUILD_INLINED')) fail('ZERYTH_BUILD_INLINED was not replaced by the build');
  return builtins;
}

export async function build({ root = ROOT, outdir = join(ROOT, 'dist'), smoke = true, log = console.log } = {}) {
  const pkg = readJson(join(root, 'package.json'));
  const lock = readJson(join(root, 'package-lock.json'));
  const { api: esbuild, version, binary } = verifyEsbuild(root);
  log('build: esbuild ' + version + ' (JS API, package.json pin and native binary agree): ' + posix(relative(root, binary)));

  const outfile = join(outdir, BIN_NAME);
  clearOutdir(outdir, root);
  if (existsSync(outfile)) fail('could not clear ' + outdir);

  // Pass 1: discover the inputs. Pass 2: write the bundle with the inlined-package list compiled in.
  const probe = await esbuild.build(buildOptions(root, outfile, undefined));
  const found = classifyInputs(probe.metafile.inputs);
  const pkgs = [...found.packages].map(([dir, name]) => inlinedPackage(root, dir, name, lock)).sort((a, b) => (a.name < b.name ? -1 : 1));
  const inlined = pkgs.map(({ name, version: v, license, copyright }) => ({ name, version: v, license, copyright }));
  const result = await esbuild.build(buildOptions(root, outfile, inlined));
  if (result.errors.length > 0) fail('esbuild reported errors: ' + JSON.stringify(result.errors));
  const again = classifyInputs(result.metafile.inputs);
  if (JSON.stringify([...again.packages]) !== JSON.stringify([...found.packages]) || JSON.stringify(again.firstParty) !== JSON.stringify(found.firstParty)) {
    fail('the two build passes saw different inputs');
  }

  // The output on disk.
  const outRel = posix(relative(root, outfile));
  if (!existsSync(outfile)) fail('esbuild did not write ' + outfile);
  const bytes = readFileSync(outfile);
  const builtins = checkBundle({ bytes, outMeta: result.metafile.outputs[outRel], outRel, firstParty: again.firstParty, root, inputs: result.metafile.inputs });

  const base = readFileSync(join(root, 'THIRD_PARTY_NOTICES'), 'utf8');
  assertPlainText('THIRD_PARTY_NOTICES', base);
  const notices = noticesText(base, pkgs);
  mkdirSync(outdir, { recursive: true });
  writeFileSync(join(outdir, NOTICES_NAME), notices);

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  log('build: ' + outRel + ' ' + String(bytes.length) + ' bytes sha256 ' + sha256);
  log('build: imports builtins ' + builtins.join(', '));
  log('build: ' + String(again.firstParty.length) + ' first-party modules; inlined: ' + (inlined.map((p) => p.name + '@' + p.version + ' (' + p.license + ')').join(', ') || 'none'));

  if (smoke) log('build: smoke ok: ' + smokeRun(outfile, resolve(outdir) === join(root, 'dist'), pkg.version, inlined));
  return { outfile, bytes: bytes.length, sha256, inlined, firstParty: again.firstParty, builtins };
}

async function main() {
  const argv = process.argv.slice(2);
  const i = argv.indexOf('--outdir');
  if (i >= 0 && argv[i + 1] === undefined) {
    console.error('build: FAIL --outdir needs a path');
    process.exit(1);
  }
  const outdir = i >= 0 ? resolve(argv[i + 1]) : join(ROOT, 'dist');
  try {
    await build({ outdir, smoke: !argv.includes('--no-smoke') });
  } catch (e) {
    console.error('build: FAIL ' + (e instanceof BuildError ? e.message : String(e?.stack ?? e)));
    process.exit(1);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
