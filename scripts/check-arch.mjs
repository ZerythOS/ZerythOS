// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Architecture checks that oxlint cannot express (security review gates 2, 3 and 4). The import-specifier rules themselves live in the
// oxlint JS plugin scripts/oxlint-zeryth-arch.mjs; this script covers what a lint rule cannot police:
//
//   1. Inline disable comments. "eslint-disable" / "oxlint-disable" (also -next-line, -line, -enable) silence JS-plugin
//      diagnostics, so the zeryth/arch-imports rule cannot report them. Any such comment in any file under src/ fails
//      here, as a plain text scan that no directive can suppress. (Blanket, not per rule: a disable of
//      no-restricted-imports bypasses the bans just the same.)
//   2. Module-resolution aliasing. The effective tsconfig/jsconfig (resolved with `tsc --showConfig`, so "extends" chains,
//      JSONC comments and \u-escaped keys cannot hide anything) must not set "paths", "baseUrl" or "rootDirs".
//   3. package.json. Root: no "imports" (#aliases), no "exports" (self-reference "zerythos/x" aliases any path), no
//      "workspaces". Every dependency name must be a valid npm name and every spec (dependencies, devDependencies,
//      optionalDependencies, peerDependencies, overrides, and the same fields of package-lock.json packages[""]) must be
//      an exact semver version that does not end in .tgz/.tar/.tar.gz (security review gate 5 F1): npm ci installs a "h.tgz" / "." /
//      "1.0.0-x.tgz" / file: / git / URL / npm: alias spec from package.json and ignores a forged lockfile "resolved", so a
//      range or tag allow-list is not enough.
//      "overrides" may also hold a "$name" reference. package-lock.json: every other key must be a node_modules/<name>
//      path, carry no "link" field, carry an exact version and resolve to exactly
//      https://registry.npmjs.org/<name>/-/<basename>-<version>.tgz with <name> taken from the key (F6), and must not
//      carry a different "name" (an alias). Under src/: no package.json at all.
//   4. node_modules under src/. oxlint and this script skip node_modules everywhere, so a tracked (git add -f) or
//      untracked src/**/node_modules would be invisible to every other check. `git ls-files` and the file system are
//      both scanned and either one fails the run.
//   5. Files oxlint would not see (N1). Ignored files under src/ (tracked with git add -f, or untracked), any path segment
//      under src/ that starts with "." and, repository-wide, every lint config or ignore file other than the root
//      .oxlintrc.json and the root .gitignore (.oxlintrc*, oxlint.config.*, .eslint*, eslint.config.*, .ignore, nested
//      .gitignore). scripts/run-oxlint.mjs also lints an explicit file list with the root config only.
//   6. File types under src/ (N2, N3, F5). Only .ts is allowed: .wasm import sections, .cts/.cjs require() and every other
//      extension reach modules that neither oxlint nor tsc check. Declaration files (any base name with a ".d." part:
//      x.d.ts, x.d.css.ts) are banned too: Node executes them and tsc skips them under skipLibCheck.
//   7. Package-manager config (F3, G1). .npmrc, .yarnrc*, pnpm-* and npm-shrinkwrap.json files anywhere in the repository,
//      on disk or in the index: a committed .npmrc "registry=" rewrites every registry.npmjs.org "resolved" URL
//      (replace-registry-host), and a committed npm-shrinkwrap.json takes precedence over package-lock.json in npm ci, so
//      the lockfile check above would not describe what npm ci fetches. CI also passes --registry explicitly.
//
// Usage: node scripts/check-arch.mjs [--root <dir>]   (default: the repository root)
// Exit 0 when clean, 1 with one "check-arch: FAIL <file>:<line>: <reason>" line per finding.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const TSC = join(HERE, '..', 'node_modules', '.bin', 'tsc');
// The self-test fixtures plant violations on purpose; the tsconfig scan must not trip over them.
// (They are still reached when a tsconfig outside them extends into them: showConfig resolves the chain.)
// The lint-config/ignore-file ban does NOT skip them: an ignore file there would hide fixtures from the self-test.
const SKIP_REL = ['test/arch-lint-fixtures'];
const SRC_ALLOWED_EXT = /\.ts$/;
// Declaration files: "x.d.ts" and TS arbitrary-extension declarations such as "x.d.css.ts" (case-insensitive).
export const SRC_DECLARATION = /\.d\./i;
const DISABLE_DIRECTIVE = /(?:eslint|oxlint)-(?:disable|enable)/gi;
const ALIAS_KEYS = ['paths', 'baseUrl', 'rootDirs'];
// Lint configs and ignore files that oxlint (or a future linter) could pick up. Only the two root files are allowed.
const LINT_CONTROL_FILE = /^(?:\.oxlint.*|oxlint\.config\..*|\.eslint.*|eslint\.config\..*|\.ignore|\.gitignore)$/i;
const LINT_CONTROL_ALLOWED = ['.oxlintrc.json', '.gitignore'];
// Package-manager config files (F3, G1). None is allowed anywhere. npm-shrinkwrap.json is one of them: `npm ci` prefers it
// to package-lock.json and follows its "link" and "resolved" entries, so the lockfile check below would not describe
// what is installed.
export const PM_CONFIG_FILE = /^(?:\.npmrc|\.yarnrc.*|pnpm-.*|npm-shrinkwrap\.json)$/i;
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
// Exact semver only (F1). npm-package-arg reads "h.tgz", ".", "..", ".x" and anything with ":" or "/" as a file, directory,
// git, URL or alias spec; ranges and tags are not needed (every dependency is pinned exactly). Prerelease and build
// identifiers are dot-separated and non-empty, as in semver. A version-shaped spec that ends in .tgz/.tar/.tar.gz
// ("1.0.0-x.tgz", "1.0.0+b.TAR") is still a file spec to npm-package-arg, so DEP_SPEC also refuses that ending.
const SEMVER_IDS = '[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*';
const EXACT_SEMVER = new RegExp('^\\d+\\.\\d+\\.\\d+(?:-' + SEMVER_IDS + ')?(?:\\+' + SEMVER_IDS + ')?$');
const FILE_TYPE = /\.(?:tgz|tar|tar\.gz)$/i;
const isExactSpec = (spec) => typeof spec === 'string' && EXACT_SEMVER.test(spec) && !FILE_TYPE.test(spec);
// An "overrides" value may reference a root dependency spec ("$name"); that spec is itself checked as exact semver.
const OVERRIDE_REF = /^\$(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;
// A valid npm package name (lower case, optional scope). Keeps keys such as "../x" or "a/b/c" out of the lockfile URL.
const NPM_NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;
const REGISTRY_URL = 'https://registry.npmjs.org/';

const posix = (p) => p.split('\\').join('/');

// opts.underSrc: walk everything (node_modules and .git included; both are banned under src/).
// opts.skipFixtures: skip SKIP_REL (tsconfig scan only).
function walk(dir, rootDir, opts = {}, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    const rel = posix(relative(rootDir, p));
    if (e.isDirectory()) {
      if (opts.underSrc !== true && (e.name === '.git' || e.name === 'node_modules')) continue;
      if (opts.skipFixtures === true && SKIP_REL.includes(rel)) continue;
      walk(p, rootDir, opts, out);
    } else out.push(p);
  }
  return out;
}

export function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

// Finding: inline disable directives. Returns [{line, reason}] for one source text.
export function disableDirectives(text) {
  const hits = [];
  for (const m of text.matchAll(DISABLE_DIRECTIVE)) {
    hits.push({
      line: lineOf(text, m.index),
      reason: 'inline lint-disable comment ("' + m[0] + '") is banned under src/: it silences the architecture rules',
    });
  }
  return hits;
}

// Finding: aliasing in an effective tsconfig. `cfg` is the parsed output of `tsc --showConfig`.
export function configAliases(cfg) {
  const opts = cfg !== null && typeof cfg === 'object' ? cfg.compilerOptions : undefined;
  const hits = [];
  if (opts === null || typeof opts !== 'object') return hits;
  for (const key of ALIAS_KEYS) {
    if (Object.hasOwn(opts, key)) {
      hits.push({ line: 1, reason: 'tsconfig "' + key + '" is banned (module-resolution aliasing hides imports from the zone rules)' });
    }
  }
  return hits;
}

function parseJson(text, what) {
  try {
    return { value: JSON.parse(text) };
  } catch (e) {
    return { error: [{ line: 1, reason: what + ' is not valid JSON: ' + String(e) }] };
  }
}

function keyLine(text, key) {
  const m = new RegExp('"' + key.replace(/[^A-Za-z0-9]/g, '\\$&') + '"\\s*:').exec(text);
  return m === null ? 1 : lineOf(text, m.index);
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Finding: root package.json "imports" / "exports" / "workspaces". Unparseable JSON fails loudly.
export function packageAliases(text) {
  const p = parseJson(text, 'package.json');
  if (p.error !== undefined) return p.error;
  const pkg = p.value;
  const hits = [];
  if (isObject(pkg)) {
    for (const key of ['imports', 'exports', 'workspaces']) {
      if (!Object.hasOwn(pkg, key)) continue;
      const why = { imports: '#aliases', exports: 'self-reference "name/x" aliases', workspaces: 'workspace packages link local directories into node_modules and' }[key];
      hits.push({ line: keyLine(text, key), reason: 'package.json "' + key + '" is banned (' + why + ' hide imports from the zone rules)' });
    }
  }
  return hits;
}

// Dependency fields of one manifest object (root package.json, or package-lock.json packages[""]). `where` names the file in
// the reasons; `lineOfKey` maps a key to a line in that file.
function manifestSpecHits(manifest, where, lineOfKey) {
  const hits = [];
  if (!isObject(manifest)) return hits;
  const bad = (field, name, spec) =>
    hits.push({
      line: lineOfKey(name),
      reason: where + ' ' + field + ' "' + name + '": spec ' + JSON.stringify(spec) + ' is not an exact semver version (ranges, tags, file:/link:/workspace:/git/URL/npm: alias/path and tarball specs are banned: npm ci installs them from the manifest, whatever the lockfile says)',
    });
  const badName = (field, name) =>
    hits.push({ line: lineOfKey(name), reason: where + ' ' + field + ' "' + name + '": not a valid npm package name' });
  for (const field of DEP_FIELDS) {
    if (!Object.hasOwn(manifest, field)) continue;
    const deps = manifest[field];
    if (!isObject(deps)) {
      hits.push({ line: lineOfKey(field), reason: where + ' "' + field + '" must be an object' });
      continue;
    }
    for (const [name, spec] of Object.entries(deps)) {
      if (!NPM_NAME.test(name)) badName(field, name);
      else if (!isExactSpec(spec)) bad(field, name, spec);
    }
  }
  if (Object.hasOwn(manifest, 'overrides')) {
    const walkOverrides = (node, path) => {
      if (typeof node === 'string') {
        if (!isExactSpec(node) && !OVERRIDE_REF.test(node)) bad('overrides', path, node);
      } else if (isObject(node)) {
        for (const [k, v] of Object.entries(node)) walkOverrides(v, k === '.' ? path : k);
      } else bad('overrides', path, node);
    };
    walkOverrides(manifest.overrides, 'overrides');
  }
  return hits;
}

// Finding: root package.json dependency names and specs (N4, F1). "h": "file:test/support" makes `import 'h/x.ts'` in
// src/ run a test helper; "h": "h.tgz" installs a committed tarball whatever the lockfile says.
export function packageDependencySpecs(text) {
  const p = parseJson(text, 'package.json');
  if (p.error !== undefined) return p.error;
  return manifestSpecHits(p.value, 'package.json', (k) => keyLine(text, k));
}

// The package name a lockfile key installs: the last name of a chain "node_modules/<name>(/node_modules/<name>)*"
// ("node_modules/a/node_modules/@s/b" is "@s/b"). undefined unless every link of the chain is a valid npm name.
const NAME_SRC = NPM_NAME.source.slice(1, -1);
const LOCK_KEY = new RegExp('^(?:node_modules/' + NAME_SRC + '/)*node_modules/(' + NAME_SRC + ')$');
export function lockKeyName(key) {
  return LOCK_KEY.exec(key)?.[1];
}

// The only accepted "resolved" for a registry package: https://registry.npmjs.org/<name>/-/<basename>-<version>.tgz.
export function registryTarball(name, version) {
  return REGISTRY_URL + name + '/-/' + name.slice(name.lastIndexOf('/') + 1) + '-' + version + '.tgz';
}

// Finding: package-lock.json (N4, F1, F6). packages[""] carries the same dependency fields as package.json and gets the
// same exact-semver check. Every other entry must be node_modules/<valid name>, not a link, not an alias (a "name" that
// differs from the key), with an exact version and exactly the registry tarball URL for that name and version.
export function lockfileSources(text) {
  const p = parseJson(text, 'package-lock.json');
  if (p.error !== undefined) return p.error;
  const lock = p.value;
  const packages = isObject(lock) ? lock.packages : undefined;
  if (!isObject(packages)) return [{ line: 1, reason: 'package-lock.json has no "packages" object (lockfileVersion 3 expected)' }];
  const hits = manifestSpecHits(packages[''], 'package-lock.json packages[""]', (k) => keyLine(text, k));
  for (const [key, entry] of Object.entries(packages)) {
    if (key === '') continue;
    const line = keyLine(text, key);
    const name = lockKeyName(key);
    if (!isObject(entry)) {
      hits.push({ line, reason: 'package-lock.json "' + key + '" is not an object' });
    } else if (Object.hasOwn(entry, 'link')) {
      // Any "link" field, not only true: arborist treats every truthy value as a link to the directory named by
      // "resolved", so { link: 1, resolved: "https://registry.npmjs.org/h/-/h-1.0.0.tgz" } symlinks a committed
      // "https:/registry.npmjs.org/h/-/h-1.0.0.tgz/" directory into node_modules (security review gate 6 adversarial pass).
      hits.push({ line, reason: 'package-lock.json "' + key + '" is a link (local directory aliased into node_modules)' });
    } else if (name === undefined) {
      hits.push({ line, reason: 'package-lock.json "' + key + '" is not a node_modules/<valid npm name> path (local or workspace package)' });
    } else if (Object.hasOwn(entry, 'name') && entry.name !== name) {
      hits.push({ line, reason: 'package-lock.json "' + key + '" installs ' + JSON.stringify(entry.name) + ' under another name (npm: alias)' });
    } else if (typeof entry.version !== 'string' || !EXACT_SEMVER.test(entry.version)) {
      hits.push({ line, reason: 'package-lock.json "' + key + '" has no exact semver version (' + JSON.stringify(entry.version ?? null) + ')' });
    } else if (entry.resolved !== registryTarball(name, entry.version)) {
      hits.push({
        line,
        reason: 'package-lock.json "' + key + '" must resolve to exactly ' + registryTarball(name, entry.version) + ' (got ' + JSON.stringify(entry.resolved ?? null) + ')',
      });
    }
  }
  return hits;
}

// Verdict on `tsc -p <file> --noEmit --listFilesOnly`. Any error other than TS18003 ("No inputs were found", normal for
// the bare fixtures) is a finding. A non-zero exit passes only when it printed at least one diagnostic and every one is
// TS18003; a crash or a kill with no diagnostic is a finding, never "clean" (N6).
export function listFilesError(failed, output) {
  const diags = output.split('\n').filter((l) => /\berror TS\d+/.test(l));
  const other = diags.filter((l) => !/\berror TS18003\b/.test(l));
  if (other.length > 0) return 'tsc could not resolve this config cleanly (showConfig would hide it): ' + other.slice(0, 2).join(' | ');
  if (failed && diags.length === 0) {
    return 'tsc --listFilesOnly failed without a TS diagnostic (crash or kill), so the config is not known to be clean: ' + output.trim().split('\n').slice(0, 2).join(' | ');
  }
  return undefined;
}

// `tsc --showConfig` for one tsconfig/jsconfig file. tsc 7.0.2 prints an EMPTY compilerOptions and exits 0 when the config
// is unreadable (missing "extends" target, invalid JSON, unknown option), so showConfig alone fails open. A second run with
// --listFilesOnly reports those config diagnostics (see listFilesError).
function showConfig(file) {
  const run = (args) => {
    try {
      const out = execFileSync(TSC, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
      return { out, failed: false };
    } catch (e) {
      const out = String(e?.stdout ?? '') + '\n' + String(e?.stderr ?? '');
      return { out: out.trim() === '' ? String(e) : out, failed: true };
    }
  };
  const shown = run(['--showConfig', '-p', file]);
  let cfg;
  try {
    cfg = JSON.parse(shown.out);
  } catch {
    return { error: 'tsc --showConfig failed: ' + shown.out.trim().split('\n').slice(0, 3).join(' | ') };
  }
  const listed = run(['-p', file, '--noEmit', '--listFilesOnly']);
  return { cfg, error: listFilesError(listed.failed, listed.out) };
}

function git(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 })
      .split('\0')
      .filter(Boolean);
  } catch (e) {
    throw new Error('git ' + args.join(' ') + ' failed in ' + root + ': ' + String(e?.stderr ?? e));
  }
}

export function checkRoot(root) {
  const findings = [];
  const add = (file, hits) => {
    for (const h of hits) findings.push({ file: posix(relative(root, file)), ...h });
  };
  const addAt = (relFile, line, reason) => findings.push({ file: relFile, line, reason });
  const once = new Set();
  const addOnce = (relFile, line, reason) => {
    if (once.has(relFile)) return;
    once.add(relFile);
    addAt(relFile, line, reason);
  };

  // src/: the file system (including node_modules and dot-directories) and the git index.
  let srcFs = [];
  try {
    srcFs = walk(join(root, 'src'), root, { underSrc: true }).map((f) => posix(relative(root, f)));
  } catch (e) {
    if (e?.code !== 'ENOENT') throw e;
  }
  const tracked = git(root, ['ls-files', '-z', '--cached']);
  const srcTracked = tracked.filter((rel) => rel.split('/')[0] === 'src');
  const onDisk = new Set(srcFs);

  for (const rel of [...new Set([...srcFs, ...srcTracked])].sort()) {
    const segs = rel.split('/');
    const nm = segs.indexOf('node_modules');
    if (nm >= 0) {
      const how = onDisk.has(rel) ? 'is banned' : 'is tracked by git (git ls-files): banned';
      addOnce(segs.slice(0, nm + 1).join('/'), 1, 'node_modules under src/ ' + how + ' (oxlint and every script skip it, so code in it is never checked)');
      continue;
    }
    const base = segs[segs.length - 1] ?? '';
    const dot = segs.slice(1).find((s) => s.startsWith('.'));
    if (dot !== undefined) addAt(rel, 1, 'dot-segment "' + dot + '" under src/ is banned (hidden and ignored-by-default paths escape the lint)');
    if (base === 'package.json') addAt(rel, 1, 'package.json under src/ is banned (a nested package can carry its own exports/imports and re-root resolution)');
    else if (!SRC_ALLOWED_EXT.test(base)) addAt(rel, 1, 'file type not allowed under src/: only .ts (wasm imports, .cts/.cjs require and other module kinds are checked by neither oxlint nor tsc)');
    else if (SRC_DECLARATION.test(base)) addAt(rel, 1, 'declaration file under src/ is banned (Node executes a .d.ts like any .ts, but tsc skips it under skipLibCheck)');
    // Disable comments: every file on disk, whatever its extension.
    if (onDisk.has(rel)) add(join(root, rel), disableDirectives(readFileSync(join(root, rel), 'latin1')));
  }

  // Ignored files under src/ (N1): tracked with git add -f, or present but untracked. oxlint directory scans skip them.
  for (const rel of git(root, ['ls-files', '-z', '--cached', '--ignored', '--exclude-standard', '--', 'src'])) {
    if (!rel.split('/').includes('node_modules')) addAt(rel, 1, 'file under src/ is tracked but matches an ignore rule (git ls-files -ci): directory scans skip it');
  }
  for (const rel of git(root, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', 'src'])) {
    if (!rel.split('/').includes('node_modules')) addAt(rel, 1, 'ignored file under src/ (git ls-files -oi): directory scans skip it');
  }

  // Repository-wide (N1, F3): package-manager configs, lint configs and ignore files, on disk (fixtures included) and in
  // the index.
  const allFs = walk(root, root).map((f) => posix(relative(root, f)));
  for (const rel of [...new Set([...allFs, ...tracked])].sort()) {
    const base = rel.slice(rel.lastIndexOf('/') + 1);
    if (PM_CONFIG_FILE.test(base)) {
      addAt(rel, 1, 'package-manager config "' + base + '" is banned anywhere in the repository (a registry= or replace-registry-host setting, or an npm-shrinkwrap.json that overrides package-lock.json, redirects what npm ci fetches)');
      continue;
    }
    if (!LINT_CONTROL_FILE.test(base)) continue;
    if (rel === base && LINT_CONTROL_ALLOWED.includes(base)) continue;
    addAt(rel, 1, 'lint config / ignore file "' + base + '" is banned here (only the root .oxlintrc.json and .gitignore): it can hide files from oxlint or turn rules off');
  }

  // Repository-wide: tsconfig/jsconfig, the root package.json and package-lock.json.
  for (const f of walk(root, root, { skipFixtures: true })) {
    const base = f.slice(f.lastIndexOf('/') + 1);
    if (/^(ts|js)config(\..+)?\.json$/.test(base)) {
      const r = showConfig(f);
      // Alias hits are the specific finding (TS 7 also rejects baseUrl outright, which would double-report it).
      const aliases = r.cfg === undefined ? [] : configAliases(r.cfg);
      if (aliases.length > 0) add(f, aliases);
      else if (r.error !== undefined) add(f, [{ line: 1, reason: r.error }]);
    } else if (base === 'package.json' && dirname(f) === root) {
      const text = readFileSync(f, 'utf8');
      add(f, packageAliases(text));
      add(f, packageDependencySpecs(text));
    } else if (base === 'package-lock.json' && dirname(f) === root) add(f, lockfileSources(readFileSync(f, 'utf8')));
  }
  return findings;
}

function main() {
  const argv = process.argv.slice(2);
  const i = argv.indexOf('--root');
  const defaultRoot = resolve(HERE, '..');
  if (i >= 0 && argv[i + 1] === undefined) {
    console.error('check-arch: --root needs a path');
    process.exit(1);
  }
  const root = i >= 0 ? resolve(argv[i + 1] ?? '') : defaultRoot;
  const findings = checkRoot(root);
  for (const f of findings) console.error('check-arch: FAIL ' + f.file + ':' + String(f.line) + ': ' + f.reason);
  if (findings.length > 0) process.exit(1);
  console.log('check-arch: ok');
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
