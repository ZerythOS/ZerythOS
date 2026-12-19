// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// L-5, the four roots the launcher grants (P1-02): characters and shapes that are refused, the workspace and install rules
// (one table, `workspace-cases.json`, run against the launcher here and against the JS rules in test/cli/selfcheck.test.ts),
// symlinks (every root is one physical path), and what the real grants allow and deny, shown by a program run with the
// launcher's real flags.
import { chmodSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FIXTURES, ROOT, type Shell, type World, availableShells, launch, makeWorld, program } from '../support/launcher-harness.ts';
import { CheckFail, type Packed, installPacked, makeScenario, removePacked, runBin, runDirect } from '../support/packed-binary.ts';


const CASES = z
  .strictObject({
    tokens: z.string(),
    cases: z.array(
      z.strictObject({
        id: z.string(),
        ws: z.string(),
        install: z.string().optional(),
        env: z.record(z.string(), z.string().nullable()).optional(),
        expect: z.enum(['ok', 'workspace-refused', 'install-writable', 'roots-overlap']),
      }),
    ),
  })
  .parse(JSON.parse(readFileSync(join(FIXTURES, 'workspace-cases.json'), 'utf8')));

const CAPS = join(FIXTURES, 'capabilities.ts');
/** The launcher's message for each refusal code. */
const TEXT = {
  'workspace-refused': 'the working directory',
  'roots-overlap': 'directories overlap',
  'install-writable': 'installed inside a directory it may write to',
} as const;

let base = '';
let p: Packed;

beforeAll(() => {
  mkdirSync(join(ROOT, '.tmp'), { recursive: true });
  base = realpathSync(mkdtempSync(join(ROOT, '.tmp', 'zeryth-roots-')));
  p = installPacked();
});

afterAll(() => {
  removePacked(p);
  rmSync(base, { recursive: true, force: true });
});

const [FIRST_SHELL] = availableShells();
if (FIRST_SHELL === undefined) throw new Error('no shell to run the launcher with');
const SHELL: Shell = FIRST_SHELL;

/** The values the case tokens stand for in one world. */
function tokens(w: World): Record<string, string> {
  return {
    dir: w.dir,
    home: w.home,
    homeParent: w.dir,
    tmp: w.tmp,
    tmpSub: w.tmp + '/project',
    xdgConfig: w.xdgConfig,
    xdgData: w.xdgData,
    xdgRuntime: w.xdgRuntime,
    config: w.configRoot,
    data: w.dataRoot,
    runtime: w.runtimeRoot,
    cwd: w.cwd,
    inst: w.install,
  };
}

function fill(text: string, w: World): string {
  const t = tokens(w);
  return text.replace(/\{(\w+)\}/g, (_m, name: string) => t[name] ?? '{' + name + '}');
}

/** A second installation of the launcher at `path` (the stub: the real bin/zeryth plus the stub bundle). */
function installAt(w: World, path: string): string {
  mkdirSync(join(path, 'bin'), { recursive: true });
  mkdirSync(join(path, 'dist'), { recursive: true });
  cpSync(w.launcher, join(path, 'bin', 'zeryth'));
  chmodSync(join(path, 'bin', 'zeryth'), 0o755);
  cpSync(join(w.install, 'dist', 'zeryth.mjs'), join(path, 'dist', 'zeryth.mjs'));
  return join(path, 'bin', 'zeryth');
}

function code(r: { stdout: string }): string[] {
  return CheckFail.parse(JSON.parse(r.stdout)).issues.map((i) => i.code);
}

describe('1-3. characters and shapes in the roots', () => {
  it('a * , or newline in an XDG directory, in HOME or in the cwd, and a relative or dot-segment XDG directory, never reach node: the launcher refuses and names the kind', () => {
    const w = makeWorld(base, 'chars');
    const kinds = [
      ['XDG_CONFIG_HOME', 'config'],
      ['XDG_DATA_HOME', 'data'],
      ['XDG_RUNTIME_DIR', 'runtime'],
    ] as const;
    for (const [variable, kind] of kinds) {
      for (const bad of ['/s*r', '/co,mma', '/new\nline', '/new\n', '/dot/../seg', '/dot/./seg', '/empty//seg', '/trailing/', 'relative/dir']) {
        const r = launch(w, SHELL, ['config', 'check'], { env: w.env({ [variable]: w.dir + (bad.startsWith('/') ? bad : '/' + bad) }) });
        const rel = launch(w, SHELL, ['config', 'check'], { env: w.env({ [variable]: bad }) });
        for (const out of bad.startsWith('relative') ? [rel] : [r]) {
          expect(out.status, variable + ' ' + JSON.stringify(bad)).toBe(1);
          expect(out.stdout).toBe('');
          expect(out.stderr, variable + ' ' + JSON.stringify(bad)).toContain('the ' + kind + ' directory');
        }
      }
    }
    for (const bad of ['/h*me', '/h,me', '/h\nme', 'relative/home', '/h/../me']) {
      const r = launch(w, SHELL, ['config', 'check'], { env: w.env({ HOME: bad.startsWith('/') ? w.dir + bad : bad, XDG_DATA_HOME: undefined, XDG_CONFIG_HOME: undefined }) });
      expect(r.status, JSON.stringify(bad)).toBe(1);
      expect(r.stderr, JSON.stringify(bad)).toContain('the HOME directory');
    }
    for (const name of ['st*r', 'co,mma', 'new\nline', 'trail\n']) {
      mkdirSync(join(w.dir, name));
      const r = launch(w, SHELL, ['config', 'check'], { cwd: join(w.dir, name) });
      expect(r.status, JSON.stringify(name)).toBe(1);
      expect(r.stderr, JSON.stringify(name)).toContain('the working directory contains');
    }
  });
});

describe('4, 5, 9. the workspace, install and overlap table, against the launcher', () => {
  for (const c of CASES.cases) {
    it(c.id + ' -> ' + c.expect, () => {
      const w = makeWorld(base, 'case-' + c.id);
      const env: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(c.env ?? {})) env[k] = v === null ? undefined : fill(v, w);
      const ws = c.ws === '/' ? '/' : fill(c.ws, w);
      mkdirSync(ws, { recursive: true });
      const launcher = c.install === undefined ? w.launcher : installAt(w, fill(c.install, w));
      const r = launch(w, SHELL, ['config', 'check'], { cwd: ws, env: w.env(env), path: launcher });
      if (c.expect === 'ok') {
        expect(r.status, r.stderr).toBe(0);
        return;
      }
      expect(r.status, r.stdout + r.stderr).toBe(1);
      expect(r.stdout).toBe('');
      expect(r.stderr).toContain(TEXT[c.expect]);
      if (c.expect === 'install-writable') expect(r.stderr).toBe('zeryth is installed inside a directory it may write to; install it globally or run it from another directory\n');
    });
  }

  it('5. through the packed binary: a project-local install (the install under the working directory) is refused with the same text', () => {
    const scn = makeScenario(p, 'local-install');
    // The packed install is <work>/install/node_modules/zerythos: a cwd of <work>/install holds it.
    const r = runBin(p, ['config', 'check'], { cwd: p.install, env: scn.env() });
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stderr).toBe('zeryth is installed inside a directory it may write to; install it globally or run it from another directory\n');
  });
});

describe('5b. the character checks hold on the final physical string', () => {
  it('a symlink whose target contains *, , or a newline is refused, for the cwd and for each XDG directory, although the lexical path is clean', () => {
    const w = makeWorld(base, 'symchars');
    for (const [i, bad] of ['st*r', 'co,mma', 'new\nline', 'trail\n'].entries()) {
      const target = join(w.dir, 'target-' + String(i) + bad);
      mkdirSync(target);
      const via = join(w.dir, 'link-' + String(i));
      symlinkSync(target, via);
      const cwd = launch(w, SHELL, ['config', 'check'], { cwd: via });
      expect(cwd.status, JSON.stringify(bad)).toBe(1);
      expect(cwd.stderr, JSON.stringify(bad)).toContain('the working directory contains');
      for (const [variable, kind] of [['XDG_CONFIG_HOME', 'config'], ['XDG_DATA_HOME', 'data'], ['XDG_RUNTIME_DIR', 'runtime']] as const) {
        const r = launch(w, SHELL, ['config', 'check'], { env: w.env({ [variable]: via }) });
        expect(r.status, variable + JSON.stringify(bad)).toBe(1);
        expect(r.stderr, variable + JSON.stringify(bad)).toContain('the ' + kind + ' directory contains');
      }
    }
  });
});

describe('6-8. one physical path per root', () => {
  it('6. a symlinked cwd is granted and reported as its physical path', () => {
    const scn = makeScenario(p, 'sym-cwd');
    const real = join(scn.dir, 'real-cwd');
    mkdirSync(real);
    symlinkSync(real, join(scn.dir, 'link-cwd'));
    const r = runBin(p, ['doctor'], { cwd: join(scn.dir, 'link-cwd'), env: scn.env() });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const doctor = z.looseObject({ paths: z.looseObject({ workspace: z.string() }) }).parse(JSON.parse(r.stdout));
    expect(doctor.paths.workspace).toBe(real);
  });

  it('7. a config root that is a symlink to a 0700 directory (a dotfiles setup) runs; the physical path is the root', () => {
    const scn = makeScenario(p, 'sym-config');
    const dotfiles = join(scn.dir, 'dotfiles-zeryth');
    mkdirSync(dotfiles, { mode: 0o700 });
    chmodSync(dotfiles, 0o700);
    writeFileSync(join(dotfiles, 'config.yaml'), 'ui:\n  theme: dark\n');
    symlinkSync(dotfiles, scn.configRoot);
    const r = runBin(p, ['config', 'check'], { cwd: scn.cwd, env: scn.env() });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const out = z.looseObject({ root: z.string(), source: z.string() }).parse(JSON.parse(r.stdout));
    expect(out.root).toBe(dotfiles);
    expect(out.source).toBe('file');
  });

  it('8. a workspace that is a symlink to the data root is refused (the physical paths are compared)', () => {
    const w = makeWorld(base, 'sym-ws-data');
    mkdirSync(w.dataRoot);
    symlinkSync(w.dataRoot, join(w.dir, 'ws-link'));
    const r = launch(w, SHELL, ['config', 'check'], { cwd: join(w.dir, 'ws-link') });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('the working directory');
  });
});

describe('10. the grants themselves, shown by a program run with the launcher flags', () => {
  const Out = z.record(z.string(), z.string());

  function caps(w: World, targets: Record<string, string>): { out: Record<string, string>; execArgv: string[] } {
    const r = launch(w, SHELL, [], { env: w.env(program(CAPS, targets)) });
    expect(r.status, r.stderr).toBe(0);
    const out = Out.parse(JSON.parse(r.stdout));
    // The launcher's flags, from a second report of the plain stub.
    const flags = launch(w, SHELL, ['x']);
    const execArgv = z.looseObject({ execArgv: z.array(z.string()) }).parse(JSON.parse(flags.stdout)).execArgv;
    return { out, execArgv };
  }

  it('write into each of the four roots works, for existing and for missing roots; a parent, <root>-evil and <root>/../x are denied', () => {
    for (const existing of [true, false]) {
      const w = makeWorld(base, existing ? 'grants-existing' : 'grants-missing');
      const roots: Record<string, string> = { config: w.configRoot, data: w.dataRoot, runtime: w.runtimeRoot, workspace: w.cwd };
      if (existing) for (const r of [w.configRoot, w.dataRoot, w.runtimeRoot]) mkdirSync(r);
      const targets: Record<string, string> = {};
      // A missing root is made first (the wildcard grant covers the root itself and what is below it): these keys come first.
      if (!existing) for (const name of ['config', 'data', 'runtime']) targets['mkdir1:' + name] = roots[name] ?? '';
      for (const [name, r] of Object.entries(roots)) {
        targets['write:' + name] = join(r, 'file');
        targets['write:' + name + '-evil'] = r + '-evil';
        targets['write:' + name + '-dotdot'] = join(r, '..', 'escaped-' + name);
        targets['write:' + name + '-parent'] = join(r, '..', 'parent-file');
      }
      const { out } = caps(w, targets);
      for (const name of Object.keys(roots)) {
        // data/run lies inside the data grant too
        if (existing || name === 'workspace') expect(out['write:' + name], name).toBe('allowed');
        expect(out['write:' + name + '-evil'], name).toBe('ERR_ACCESS_DENIED');
        expect(out['write:' + name + '-dotdot'], name).toBe('ERR_ACCESS_DENIED');
      }
      expect(out['write:config-parent']).toBe('ERR_ACCESS_DENIED');
      expect(out['write:data-parent']).toBe('ERR_ACCESS_DENIED');
      expect(out['write:workspace-parent']).toBe('ERR_ACCESS_DENIED');
      if (!existing) {
        for (const name of ['config', 'data', 'runtime']) expect(out['mkdir1:' + name], name).toBe('allowed');
        for (const name of ['config', 'data', 'runtime']) expect(out['write:' + name], name).toBe('allowed');
      }
    }
  });

  it('exactly four --allow-fs-write flags, each a root plus /*, no other *, no comma', () => {
    const w = makeWorld(base, 'grants-flags');
    const { execArgv } = caps(w, {});
    const writes = execArgv.filter((a) => a.startsWith('--allow-fs-write='));
    expect(writes).toHaveLength(4);
    for (const flag of writes) {
      const value = flag.slice('--allow-fs-write='.length);
      expect(value.endsWith('/*')).toBe(true);
      expect(value.slice(0, -2)).not.toContain('*');
      expect(value).not.toContain(',');
    }
    expect(writes.map((x) => x.slice('--allow-fs-write='.length, -2)).sort()).toEqual([w.configRoot, w.cwd, w.dataRoot, w.runtimeRoot].sort());
  });

  it('a root whose parent is also missing: mkdir of the root alone fails (ENOENT); the parent and the sibling are denied; the decision on creating roots is P1-03\'s', () => {
    const w = makeWorld(base, 'grants-missing-parent');
    // A fresh HOME without ~/.local/share: the data root and the fallback runtime root have no parent yet.
    const env = w.env({ XDG_DATA_HOME: undefined, XDG_RUNTIME_DIR: undefined });
    const data = join(w.home, '.local', 'share', 'zeryth');
    const r = launch(w, SHELL, [], { env: { ...env, ...program(CAPS, { 'mkdir1:data': data, 'mkdir1:parent': join(w.home, '.local'), 'write:parent': join(w.home, '.local', 'f') }) } });
    expect(r.status, r.stderr).toBe(0);
    const out = Out.parse(JSON.parse(r.stdout));
    expect(out['mkdir1:data']).toBe('ENOENT');
    expect(out['mkdir1:parent']).toBe('ERR_ACCESS_DENIED');
    expect(out['write:parent']).toBe('ERR_ACCESS_DENIED');
  });

  it('a recursive mkdir of a root under a missing parent succeeds and makes the missing parents too: Node checks the leaf only (a limit; whether to create roots is decided where they are first created)', () => {
    const w = makeWorld(base, 'grants-mkdirp');
    const env = w.env({ XDG_DATA_HOME: undefined, XDG_RUNTIME_DIR: undefined });
    const data = join(w.home, '.local', 'share', 'zeryth');
    const r = launch(w, SHELL, [], { env: { ...env, ...program(CAPS, { 'mkdir:data': data }) } });
    expect(r.status, r.stderr).toBe(0);
    expect(Out.parse(JSON.parse(r.stdout))['mkdir:data']).toBe('allowed');
    expect(readdirSync(join(w.home, '.local'))).toEqual(['share']);
  });

  it('a direct run claiming the launcher with a grant that is not one of the roots is refused: the parent of a root, <root>-evil/*, or a missing grant', () => {
    const scn = makeScenario(p, 'forged');
    const roots = [scn.configRoot, scn.dataRoot, scn.runtimeRoot, scn.cwd];
    const good = roots.map((r) => '--allow-fs-write=' + r + '/*');
    const mutations: ReadonlyArray<readonly [string, string[]]> = [
      ['a parent', [...good.slice(1), '--allow-fs-write=' + scn.xdgConfig + '/*']],
      ['evil', [...good.slice(1), '--allow-fs-write=' + scn.configRoot + '-evil/*']],
      ['missing one', good.slice(1)],
      ['extra one', [...good, '--allow-fs-write=' + scn.home + '/*']],
      ['wildcard everything', [...good.slice(1), '--allow-fs-write=*']],
    ];
    for (const [name, grants] of mutations) {
      mkdirSync(scn.configRoot, { recursive: true, mode: 0o700 });
      const r = runDirect(p, ['--permission', '--allow-fs-read=*', ...grants, '--allow-child-process', '--allow-net', '--disable-warning=ExperimentalWarning', '--disable-warning=PERM0002'], ['config', 'check'], {
        cwd: scn.cwd,
        env: scn.env({ set: { ZERYTH_LAUNCH_STRIPPED: '' } }),
      });
      expect(r.status, name + r.stdout).toBe(1);
      expect(code(r), name).toContain(name === 'wildcard everything' ? 'flag-refused' : 'grant-mismatch');
    }
    // Direct mode (no claim): a narrower set is fine, a parent or <root>-evil is not.
    const narrow = runDirect(p, ['--permission', '--allow-fs-read=*', '--allow-fs-write=' + scn.configRoot], ['config', 'check'], { cwd: scn.cwd, env: scn.env() });
    expect(narrow.status, narrow.stdout + narrow.stderr).toBe(0);
    for (const bad of [scn.xdgConfig, scn.configRoot + '-evil/*']) {
      const r = runDirect(p, ['--permission', '--allow-fs-read=*', '--allow-fs-write=' + bad], ['config', 'check'], { cwd: scn.cwd, env: scn.env() });
      expect(r.status, bad).toBe(1);
      expect(code(r), bad).toContain('grant-mismatch');
    }
  });

  it('11. known behaviour: a symlink inside the workspace that points outside lets the fs API write outside (a limit, pinned)', () => {
    const w = makeWorld(base, 'grants-symlink');
    const outside = join(w.dir, 'outside-the-roots');
    mkdirSync(outside);
    symlinkSync(outside, join(w.cwd, 'link'));
    const { out } = caps(w, { 'write:through-link': join(w.cwd, 'link', 'escaped') });
    expect(out['write:through-link']).toBe('allowed');
    expect(lstatSync(join(outside, 'escaped')).isFile()).toBe(true);
  });
});
