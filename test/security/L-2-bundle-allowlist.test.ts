// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// L-2, the bundle's builtin allowlist per input (P1-02): a builtin that one file may import is not allowed to the others,
// and nothing imports sqlite, net, http or child_process yet. The real build runs on a copy of the sources with one
// planted import; the build must fail naming the input and the builtin. Also the interim source guard for the one file that
// may import `os`: it imports exactly `tmpdir` and nothing in the file exports or wraps it (the lint rule that replaces this
// guard lands with the first real builtin zone).
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '..', '..');
let base = '';

beforeAll(() => {
  mkdirSync(join(ROOT, '.tmp'), { recursive: true });
  base = realpathSync(mkdtempSync(join(ROOT, '.tmp', 'zeryth-allow-')));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

/** A copy of the build inputs; zod and yaml are copied (the metafile sees them under this root), the rest is linked. */
function fixtureRoot(label: string): string {
  const dir = join(base, label + '-' + String(readdirSync(base).length));
  mkdirSync(dir);
  cpSync(join(ROOT, 'src'), join(dir, 'src'), { recursive: true });
  for (const f of ['package.json', 'package-lock.json', 'THIRD_PARTY_NOTICES', 'LICENSE', 'TRADEMARKS.md', 'tsconfig.json']) cpSync(join(ROOT, f), join(dir, f));
  mkdirSync(join(dir, 'node_modules'));
  for (const name of readdirSync(join(ROOT, 'node_modules'))) {
    if (name.startsWith('.')) continue;
    if (name === 'zod' || name === 'yaml') cpSync(join(ROOT, 'node_modules', name), join(dir, 'node_modules', name), { recursive: true });
    else symlinkSync(join(ROOT, 'node_modules', name), join(dir, 'node_modules', name));
  }
  return dir;
}

interface BuildRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** The real build (esbuild, the metafile checks) on `root`, in a child process, without the smoke run. */
function buildIn(root: string): BuildRun {
  const script = "import { build } from " + JSON.stringify(join(ROOT, 'scripts', 'build.mjs')) + "; try { await build({ root: process.argv[1], outdir: process.argv[1] + '/dist', smoke: false, log() {} }); } catch (e) { console.error(String(e instanceof Error ? e.message : e)); process.exit(1); }";
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script, root], { encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '' }, timeout: 120_000 });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Add `src/cli/<name>.ts` with `body` and make main.ts import it. */
function plant(root: string, name: string, body: string): void {
  writeFileSync(join(root, 'src', 'cli', name + '.ts'), body);
  appendFileSync(join(root, 'src', 'cli', 'main.ts'), "\nimport './" + name + ".ts';\n");
}

describe('1, 2. a planted builtin in a first-party input fails the real build', () => {
  for (const [spec, shown] of [
    ['node:net', 'net'],
    ['node:child_process', 'child_process'],
    ['node:http', 'http'],
    ['node:sqlite', 'node:sqlite'],
  ] as const) {
    it(spec + ' from src/cli/planted.ts: the build names the input and the builtin', () => {
      const root = fixtureRoot('planted');
      plant(root, 'planted', "import * as m from '" + spec + "';\nexport const used = typeof m;\n");
      const r = buildIn(root);
      expect(r.status, r.stdout + r.stderr).toBe(1);
      // The flat list refuses first for modules no input may import; the per-input list names the input when only that is wrong.
      expect(r.stderr).toMatch(new RegExp('(outside ALLOWED_BUILTINS: .*' + shown.replace(':', ':') + ')|(src/cli/planted\\.ts imports ' + shown + ')'));
    });
  }

  it('sqlite is allowed from no input, selfcheck.ts included', () => {
    const root = fixtureRoot('sqlite-selfcheck');
    appendFileSync(join(root, 'src', 'cli', 'selfcheck.ts'), "\nimport * as sqlite from 'node:sqlite';\nexport const sqliteUsed = typeof sqlite;\n");
    const r = buildIn(root);
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stderr).toMatch(/node:sqlite/);
  });
});

describe('3, 4. inlined packages and the real inputs', () => {
  it('3. fs imported by an inlined yaml input fails, naming the input', () => {
    const root = fixtureRoot('yaml-fs');
    const probe = readFileSync(join(root, 'node_modules', 'yaml', 'package.json'), 'utf8');
    expect(probe).toContain('"name": "yaml"');
    appendFileSync(join(root, 'node_modules', 'yaml', 'dist', 'index.js'), "\nrequire('node:fs');\n");
    const r = buildIn(root);
    expect(r.status, r.stdout + r.stderr).toBe(1);
    // yaml's CommonJS require('node:fs') becomes the virtual module zeryth-builtin:fs, which no list allows.
    expect(r.stderr).toMatch(/(zeryth-builtin:fs|node_modules\/yaml\/\S+) imports fs, which is not allowed for that input \(allowed: none\)/);
  });

  it('4. the real tree builds: every input passes its own list', () => {
    const root = fixtureRoot('real');
    const r = buildIn(root);
    expect(r.status, r.stdout + r.stderr).toBe(0);
  });
});

describe('5. os is allowed from src/cli/selfcheck.ts only, and the key is exact', () => {
  for (const name of ['selfcheck.ts.bak', 'selfcheck/x']) {
    it('a planted ' + name + ' importing os fails the build', () => {
      const root = fixtureRoot('os-' + name.replace(/[^a-z]/g, ''));
      if (name === 'selfcheck/x') mkdirSync(join(root, 'src', 'cli', 'selfcheck'));
      const file = name === 'selfcheck/x' ? join(root, 'src', 'cli', 'selfcheck', 'x.ts') : join(root, 'src', 'cli', 'selfcheck.ts.bak.ts');
      writeFileSync(file, "import { tmpdir } from 'node:os';\nexport const t = tmpdir();\n");
      appendFileSync(join(root, 'src', 'cli', 'main.ts'), "\nimport '" + (name === 'selfcheck/x' ? './selfcheck/x.ts' : './selfcheck.ts.bak.ts') + "';\n");
      const r = buildIn(root);
      expect(r.status, r.stdout + r.stderr).toBe(1);
      expect(r.stderr).toMatch(/imports os, which is not allowed for that input/);
    });
  }

  it('node:os and os are the same builtin for the real selfcheck.ts', () => {
    const root = fixtureRoot('os-bare');
    const file = join(root, 'src', 'cli', 'selfcheck.ts');
    writeFileSync(file, readFileSync(file, 'utf8').replace("from 'node:os';", "from 'os';"));
    expect(buildIn(root).status).toBe(0);
  });
});

/**
 * The interim guard for the one file that may import `os`, as a function on source text so the fixtures below can show that
 * each violation fails it. Comments are removed and the inside of strings blanked first.
 */
function guardProblems(source: string): string[] {
  const problems: string[] = [];
  const code = blank(source);
  const osImports = [...code.matchAll(/(?:^|[^\w$.])(?:import|export)\b[^;]*?\bfrom\s*(['"])(?:node:)?os\1|(?:^|[^\w$.])import\s*(['"])(?:node:)?os\2/gm)];
  // After blanking, the module name is still in the text (only the contents of strings that are not module names are the
  // concern), so look at the original text for the import lines.
  const lines = stripComments(source).split('\n');
  const osLines = lines.filter((l) => /(?:from\s*|import\s*)['"](?:node:)?os['"]/.test(l));
  if (osLines.length !== 1) problems.push('there must be exactly one import of os, found ' + String(osLines.length));
  else if (osLines[0]?.trim() !== "import { tmpdir } from 'node:os';") problems.push('the one import of os must be exactly: import { tmpdir } from \'node:os\';');
  if (/\bimport\s*\(/.test(code)) problems.push('a dynamic import');
  if (/\brequire\s*\(/.test(code)) problems.push('a require call');
  if (/\bimport\s+\*\s+as\b|\bimport\s+\w+\s*(,|from)/.test(code) && osImports.length > 1) problems.push('a namespace or default import of os');
  if (/\bexport\s*\*/.test(code)) problems.push('an export *');
  for (const statement of exportStatements(code)) {
    // What an export may not do with the binding: name it in an export list (either side of `as`), declare the name, make it
    // the default export, or alias it (`export const x = tmpdir`). Calling it inside an exported function is fine: that
    // exports a path, not the builtin.
    const names =
      /^export\s*\{[^}]*\btmpdir\b/.test(statement) ||
      /^export\s+(?:const|let|var|function|class)\s+tmpdir\b/.test(statement) ||
      /^export\s+default\s+tmpdir\b/.test(statement) ||
      /^export\s+(?:const|let|var)\s+[\w$]+\s*(?::[^=]+)?=\s*tmpdir\s*[;,]/.test(statement);
    if (names) problems.push('an export that names tmpdir');
  }
  return problems;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

/** Comments out, the contents of '..', "..." and `...` replaced by spaces: what is left is syntax and identifiers. */
function blank(source: string): string {
  return stripComments(source).replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, (m) => m[0] + ' '.repeat(m.length - 2) + m[0]);
}

/** Each top-level `export` statement, to its closing `;` (or `}` for a function, class, enum or interface). */
function exportStatements(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/^export\b/gm)) {
    const start = m.index;
    let depth = 0;
    let end = code.length;
    const block = /^export\s+(?:default\s+)?(?:async\s+)?(?:function|class|enum|interface)\b/.test(code.slice(start, start + 60));
    for (let i = start; i < code.length; i += 1) {
      const c = code[i];
      if (c === '(' || c === '[' || c === '{') depth += 1;
      else if (c === ')' || c === ']' || c === '}') {
        depth -= 1;
        if (depth === 0 && c === '}' && block) {
          end = i + 1;
          break;
        }
      } else if (c === ';' && depth === 0) {
        end = i + 1;
        break;
      }
    }
    out.push(code.slice(start, end));
  }
  return out;
}

describe('6. interim guard for C-D4.2 on src/cli/selfcheck.ts (the lint rule itself lands with the first real builtin zone)', () => {
  const real = readFileSync(join(ROOT, 'src', 'cli', 'selfcheck.ts'), 'utf8');
  const GOOD = "import { tmpdir } from 'node:os';\nexport function where(): string {\n  return tmpdir();\n}\n";

  it('the real file passes', () => {
    expect(guardProblems(real)).toEqual([]);
    expect(real).toContain("import { tmpdir } from 'node:os';");
  });

  it('the guard is not vacuous: the minimal good file passes and each violation fails it', () => {
    expect(guardProblems(GOOD)).toEqual([]);
    const bad: ReadonlyArray<readonly [string, string]> = [
      ['a namespace import', "import * as os from 'node:os';\nexport const t = os.tmpdir();\n"],
      ['a default import', "import os from 'node:os';\nexport const t = os.tmpdir();\n"],
      ['a bare specifier', "import { tmpdir } from 'os';\nexport function f() { return tmpdir(); }\n"],
      ['an extra name', "import { tmpdir, homedir } from 'node:os';\nexport function f() { return tmpdir(); }\n"],
      ['a second import', GOOD + "import { homedir } from 'node:os';\n"],
      ['a dynamic import', GOOD + "export const lazy = () => import('node:os');\n"],
      ['a require', GOOD + "export const r = require('node:os');\n"],
      ['a side-effect import', GOOD + "import 'node:os';\n"],
      ['export *', GOOD + "export * from 'node:os';\n"],
      ['export { tmpdir }', GOOD + 'export { tmpdir };\n'],
      ['export { tmpdir as t }', GOOD + 'export { tmpdir as t };\n'],
      ['export const tmpdir', GOOD + 'export const tmpdir = 1;\n'],
      ['export default tmpdir', GOOD + 'export default tmpdir;\n'],
      ['export const alias = tmpdir', GOOD + 'export const alias = tmpdir;\n'],
      ['export function tmpdir', GOOD + 'export function tmpdir(): string {\n  return "/";\n}\n'],
      ['no import', 'export const x = 1;\n'],
    ];
    for (const [name, source] of bad) expect(guardProblems(source), name).not.toEqual([]);
    // Comments and strings that mention these things are not violations.
    // Calling it inside an exported function exports a path, not the builtin: allowed.
    expect(guardProblems(GOOD + 'export function wrap(): string {\n  return tmpdir() + "/x";\n}\n')).toEqual([]);
    expect(guardProblems("// import * as os from 'node:os'; export { tmpdir };\n/* export * from 'x' */\n" + GOOD + "export const s = 'export { tmpdir }';\n")).toEqual([]);
  });
});
