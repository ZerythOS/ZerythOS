// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Licence gate for production dependencies (rules from the project's licence review).
// - Parses SPDX expressions: OR passes if any branch is allowed, AND needs all branches.
// - Fails on GPL-2.0-only, bare GPL-2.0 / LGPL-2.x, unknown, UNLICENSED, missing.
// - Every production dependency that ships a .node file needs an entry in
//   licence-elections.json whose notice_sha256 matches its LICENSE.third-party.md.
// - A NOTICE file in a production dependency must be mentioned in THIRD_PARTY_NOTICES.
// Source of the dependency list: package-lock.json (packages without "dev": true),
// resolved in node_modules. With no production dependencies the gate passes.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOW = new Set([
  'MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'Apache-2.0', 'Unicode-3.0',
  'Python-2.0', 'BlueOak-1.0.0', 'CC0-1.0', 'GPL-2.0-or-later', 'LGPL-2.1-or-later',
  'GPL-3.0-only', 'GPL-3.0-or-later', 'LGPL-3.0-only', 'LGPL-3.0-or-later',
  'AGPL-3.0-only', 'AGPL-3.0-or-later', 'MPL-2.0',
]);
const ALLOW_WITH = new Set(['Apache-2.0 WITH LLVM-exception']);
const ALIAS = { 'GPL-2.0+': 'GPL-2.0-or-later', 'GPL-3.0+': 'GPL-3.0-or-later', 'LGPL-2.1+': 'LGPL-2.1-or-later',
  'LGPL-3.0+': 'LGPL-3.0-or-later', 'AGPL-3.0+': 'AGPL-3.0-or-later', 'GPL-3.0': 'GPL-3.0-only',
  'LGPL-3.0': 'LGPL-3.0-only', 'AGPL-3.0': 'AGPL-3.0-only' };

function tokenize(expr) {
  const toks = expr.replace(/\(/g, ' ( ').replace(/\)/g, ' ) ').split(/\s+/).filter(Boolean);
  return toks;
}

// Returns { ok: boolean, chosen: string[] }
export function evaluate(expr) {
  if (typeof expr !== 'string' || !expr.trim()) return { ok: false, chosen: [], why: 'missing' };
  const toks = tokenize(expr);
  let pos = 0;
  const peek = () => toks[pos];
  const next = () => toks[pos++];

  function parseOr() {
    let left = parseAnd();
    while (peek() && peek().toUpperCase() === 'OR') {
      next();
      const right = parseAnd();
      // OR: prefer the first allowed branch, record it.
      left = left.ok ? left : right;
    }
    return left;
  }
  function parseAnd() {
    let left = parseAtom();
    while (peek() && peek().toUpperCase() === 'AND') {
      next();
      const right = parseAtom();
      left = { ok: left.ok && right.ok, chosen: [...left.chosen, ...right.chosen], why: left.ok ? right.why : left.why };
    }
    return left;
  }
  function parseAtom() {
    const t = next();
    if (t === undefined) throw new Error('unexpected end');
    if (t === '(') {
      const inner = parseOr();
      if (next() !== ')') throw new Error('missing )');
      return inner;
    }
    let id = ALIAS[t] ?? t;
    if (peek() && peek().toUpperCase() === 'WITH') {
      next();
      id = id + ' WITH ' + next();
      return ALLOW_WITH.has(id) ? { ok: true, chosen: [id] } : { ok: false, chosen: [], why: 'not allowed: ' + id };
    }
    return ALLOW.has(id) ? { ok: true, chosen: [id] } : { ok: false, chosen: [], why: 'not allowed: ' + id };
  }
  try {
    const r = parseOr();
    if (pos !== toks.length) return { ok: false, chosen: [], why: 'unparsable' };
    return r;
  } catch (e) {
    return { ok: false, chosen: [], why: 'unparsable: ' + e.message };
  }
}

function findNode(dir, depth = 0) {
  if (depth > 6 || !existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) out.push(...findNode(p, depth + 1));
    else if (name.endsWith('.node')) out.push(p);
  }
  return out;
}

export function run(root = process.cwd()) {
  const lockPath = join(root, 'package-lock.json');
  if (!existsSync(lockPath)) return { errors: ['package-lock.json missing (commit the lockfile)'], count: 0 };
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  const elections = JSON.parse(readFileSync(join(root, 'licence-elections.json'), 'utf8')).elections ?? {};
  const notices = existsSync(join(root, 'THIRD_PARTY_NOTICES')) ? readFileSync(join(root, 'THIRD_PARTY_NOTICES'), 'utf8') : '';
  const errors = [];
  let count = 0;
  for (const [path, meta] of Object.entries(lock.packages ?? {})) {
    if (!path || meta.dev) continue;
    count++;
    if (!/^(node_modules\/(@[^/]+\/)?[^/]+)+$/.test(path) || path.split('/').includes('..')) {
      errors.push(path + ': unexpected package path in package-lock.json');
      continue;
    }
    const dir = join(root, path);
    const name = meta.name ?? path.replace(/^.*node_modules\//, '');
    const pj = existsSync(join(dir, 'package.json')) ? JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) : {};
    const lic = typeof pj.license === 'string' ? pj.license : meta.license;
    const r = evaluate(lic);
    if (!r.ok) errors.push(name + ': licence "' + lic + '" fails (' + r.why + ')');
    if (existsSync(join(dir, 'NOTICE')) && !notices.includes(name)) errors.push(name + ': has a NOTICE file not reproduced in THIRD_PARTY_NOTICES');
    // CI installs with --ignore-scripts, so binaries fetched by install scripts are not on disk:
    // treat an install script or a native build file as "ships native code" too.
    const native = findNode(dir).length || meta.hasInstallScript || pj.gypfile || existsSync(join(dir, 'binding.gyp'));
    if (native) {
      const id = name + '@' + (meta.version ?? pj.version ?? '');
      const key = Object.keys(elections).find((k) => k === id || (k.startsWith(name + '@') && k.endsWith('*') && id.startsWith(k.slice(0, -1))));
      if (!key) errors.push(name + ': ships a .node file but has no entry in licence-elections.json');
      else {
        const tp = join(dir, 'LICENSE.third-party.md');
        const hash = existsSync(tp) ? createHash('sha256').update(readFileSync(tp)).digest('hex') : null;
        const want = elections[key]?.notice_sha256;
        if (typeof want !== 'string' || !/^[0-9a-f]{64}$/.test(want) || hash !== want) errors.push(name + ': LICENSE.third-party.md hash changed or missing (re-review required)');
      }
    }
  }
  return { errors, count };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { errors, count } = run();
  if (errors.length) {
    console.error('licence-gate: FAIL');
    for (const e of errors) console.error('  ' + e);
    process.exit(1);
  }
  console.log('licence-gate: ok (' + count + ' production dependencies)');
}
