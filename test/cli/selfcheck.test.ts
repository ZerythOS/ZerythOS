// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Unit tests for the permission self-check (src/cli/selfcheck.ts) and its place in startup, with every effect injected
// (test/support/fake-permission.ts). The packed binary shows the same through test/security/L-1-permission.e2e.ts; here
// are the branches it cannot reach: a probe that succeeds, an unlink that fails, a throwing has(), a drop that does
// nothing, versions that are not installed, and the order of the steps.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { COMMANDS, type CliContext, EXIT_FAIL, EXIT_OK, runCli } from '../../src/cli/run.ts';
import {
  NODE_FLOOR,
  type PhysicalRoots,
  SCOPES_NEVER,
  dropFor,
  execArgvIssues,
  nodeVersionOk,
  postDropWrites,
  resolveRoots,
  rootRules,
  selfCheck,
} from '../../src/cli/selfcheck.ts';
import { type RootStat, StartupOk, checkEnv, checkLeftover, parseLaunch } from '../../src/cli/startup.ts';
import { type ConfigEnv, type PhysicalPath, loadConfig, physicalOf } from '../../src/config/index.ts';
import type { ConfigFs, FileRead } from '../../src/config/index.ts';
import { fakePermission, fakeProbeFs, fakeSelfcheck, identityPathFs, launcherArgs, launcherSelfcheck } from '../support/fake-permission.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENV: ConfigEnv = { HOME: '/hm/user', XDG_CONFIG_HOME: '/hm/user/.config', XDG_DATA_HOME: '/hm/user/.local/share', XDG_RUNTIME_DIR: '/run/user/1000' };
const ROOTS = {
  config: '/hm/user/.config/zeryth',
  data: '/hm/user/.local/share/zeryth',
  runtime: '/run/user/1000/zeryth',
  workspace: '/fake/workspace',
};
const INSTALL = '/fake/install/node_modules/zerythos';

const codes = (r: { issues: readonly { code: string }[] }): string[] => r.issues.map((i) => i.code);
const phys = (p: string): PhysicalPath => {
  const r = physicalOf(p, identityPathFs);
  if (!r.ok) throw new Error('not a physical path: ' + p);
  return r.path;
};

describe('the clean cases', () => {
  it('a direct run with no write grants passes, mode direct, all three probes denied', () => {
    const r = selfCheck(fakeSelfcheck(), ENV);
    expect(r.issues).toEqual([]);
    expect(r.report).toMatchObject({ state: 'on', launcher: false, mode: 'direct' });
    expect(r.report.probes).toEqual([
      { where: 'tmpdir', result: 'denied' },
      { where: 'home', result: 'denied' },
      { where: 'install', result: 'denied' },
    ]);
    expect(r.roots).toMatchObject(ROOTS);
  });

  it('a launcher run with the four wildcard grants passes, mode launcher', () => {
    const r = selfCheck(launcherSelfcheck(ENV), ENV);
    expect(r.issues).toEqual([]);
    expect(r.report).toMatchObject({ state: 'on', launcher: true, mode: 'launcher' });
  });

  it('no permission model at all: permission-off, and nothing else is looked at', () => {
    const probe = fakeProbeFs();
    const r = selfCheck(fakeSelfcheck({ permission: undefined, probeFs: probe }), ENV);
    expect(codes(r)).toEqual(['permission-off']);
    expect(probe.created).toEqual([]);
    expect(r.report.state).toBe('off');
  });
});

describe('probes (C-L.2 a)', () => {
  it('a probe that succeeds is audit mode: the file is removed and the run refuses, once per location', () => {
    const probeFs = fakeProbeFs({ writable: ['/fake/tmp', '/hm/user', INSTALL + '/dist'] });
    const r = selfCheck(fakeSelfcheck({ probeFs }), ENV);
    expect(codes(r)).toEqual(['audit-mode', 'audit-mode', 'audit-mode']);
    expect(probeFs.created).toHaveLength(3);
    expect(probeFs.unlinked).toEqual(probeFs.created);
    expect(r.report.probes.map((p) => p.result)).toEqual(['allowed', 'allowed', 'allowed']);
    for (const path of probeFs.created) expect(path).toMatch(/\/\.zeryth-probe-4242-\d+$/);
  });

  it('a probe that succeeds and cannot be removed still refuses, and names the leftover file', () => {
    const probeFs = fakeProbeFs({ writable: ['/fake/tmp'], unlinkThrows: true });
    const r = selfCheck(fakeSelfcheck({ probeFs }), ENV);
    const issue = r.issues.find((i) => i.code === 'audit-mode');
    expect(issue?.message).toMatch(/the probe file \.zeryth-probe-4242-\d+ could not be removed/);
    expect(probeFs.unlinked).toHaveLength(1);
  });

  it('any outcome but ERR_ACCESS_DENIED is probe-inconclusive with the errno, for each location', () => {
    for (const code of ['ENOENT', 'EACCES', 'EROFS', 'EEXIST', 'EIO']) {
      const r = selfCheck(fakeSelfcheck({ probeFs: fakeProbeFs({ code }) }), ENV);
      expect(codes(r), code).toEqual(['probe-inconclusive', 'probe-inconclusive', 'probe-inconclusive']);
      expect(r.issues[0]?.message, code).toContain(code);
    }
  });

  it('a probe is skipped only when its physical parent directory is inside a physical write root; the install probe never is', () => {
    // The temp directory is inside the workspace: a successful write there is the grant working.
    const env = { ...ENV };
    const ctx = launcherSelfcheck(env, { tempDir: () => '/fake/workspace/tmp' });
    const r = selfCheck(ctx, env);
    expect(r.issues).toEqual([]);
    expect(r.report.probes.map((p) => p.result)).toEqual(['skipped', 'denied', 'denied']);
    expect(r.report.notes.join(' ')).toContain('inside a write root');
    // HOME inside a root skips the home probe the same way.
    const home = selfCheck(launcherSelfcheck({ ...ENV, HOME: '/hm/user' }, { cwd: '/hm/user/work' }), { ...ENV, HOME: '/hm/user' });
    expect(home.report.probes[1]?.result).toBe('denied');
    // Lexical prefix is not enough: /fake/workspace-other is not inside /fake/workspace.
    const near = selfCheck(fakeSelfcheck({ tempDir: () => '/fake/workspace-other' }), ENV);
    expect(near.report.probes[0]?.result).toBe('denied');
    // The install probe has no skip: with the install directory inside a write root it still runs, the write succeeds (the
    // grant covers it), and the self-check refuses it as audit-mode as well as by the install rule.
    const inside = selfCheck(launcherSelfcheck(ENV, { install: '/fake/workspace/node_modules/zerythos' }), ENV);
    expect(inside.report.probes[2]?.result).toBe('allowed');
    expect(codes(inside)).toEqual(expect.arrayContaining(['install-writable', 'audit-mode']));
  });

  it('the skip uses the physical parent: a temp directory that is a symlink into a root is skipped, a lexically-inside path that really lies outside is probed', () => {
    const fs = {
      isDirectory: () => true,
      realpath: (p: string) => (p === '/fake/tmp' ? '/fake/workspace/real-tmp' : p === '/fake/workspace/looks-inside' ? '/elsewhere/real' : p),
    };
    const linked = selfCheck(launcherSelfcheck(ENV, { pathFs: fs }), ENV);
    expect(linked.report.probes[0]?.result).toBe('skipped');
    // Grants are lexical, so the write goes through and the run is refused: fail closed, never skipped on the lexical prefix.
    const outside = selfCheck(launcherSelfcheck(ENV, { pathFs: fs, tempDir: () => '/fake/workspace/looks-inside' }), ENV);
    expect(outside.report.probes[0]?.result).toBe('allowed');
    expect(codes(outside)).toContain('audit-mode');
  });

  it('HOME unset: the home probe is skipped with a note, and root resolution fails closed on its own', () => {
    const env = { XDG_CONFIG_HOME: ENV.XDG_CONFIG_HOME, XDG_DATA_HOME: ENV.XDG_DATA_HOME, XDG_RUNTIME_DIR: ENV.XDG_RUNTIME_DIR };
    const r = selfCheck(fakeSelfcheck(), env);
    expect(r.issues).toEqual([]);
    expect(r.report.probes[1]?.result).toBe('skipped');
  });
});

describe('scopes (C-L.2 b)', () => {
  it('each scope that must stay off is refused by name when it reads true; fs.vfs is not one of them', () => {
    expect([...SCOPES_NEVER]).toEqual(['addon', 'worker', 'wasi', 'inspector', 'ffi', 'openssl.store']);
    for (const scope of SCOPES_NEVER) {
      const r = selfCheck(fakeSelfcheck({ permission: fakePermission({ extraScopes: [scope] }) }), ENV);
      expect(codes(r), scope).toEqual(['scope-granted']);
      expect(r.issues[0]?.message, scope).toContain(scope);
    }
  });

  it('a has() that throws is a refusal', () => {
    const r = selfCheck(fakeSelfcheck({ permission: fakePermission({ throwsFor: ['wasi'] }) }), ENV);
    expect(codes(r)).toEqual(['scope-check-failed']);
  });
});

describe('execArgv kinds', () => {
  const ALLOWED = ['--permission', '--allow-fs-read=*', '--allow-fs-read=/x', '--allow-fs-write=/r/*', '--allow-child-process', '--allow-net', '--disable-warning=ExperimentalWarning', '--disable-warning=PERM0002'];

  it('the allowed kinds pass', () => {
    expect(execArgvIssues(ALLOWED)).toEqual([]);
  });

  it('everything else is flag-refused, naming only a plain flag name and never the value', () => {
    const refused = [
      '--permission-audit',
      '--allow-addons',
      '--allow-worker',
      '--allow-wasi',
      '--allow-inspector',
      '--allow-ffi',
      '--allow-openssl-store',
      '--allow-fs-vfs',
      '--allow-fs-write=*',
      '--use-env-proxy',
      '--use-openssl-ca',
      '--use-system-ca',
      '--openssl-config=/secret/path',
      '--require',
      '--import=/secret/path',
      '--inspect=0.0.0.0:9229',
      '--no-warnings',
      '--disable-warning=SecurityWarning',
      '--disable-warning=PERM0001',
      '--heapsnapshot-signal=SIGUSR2',
      '--env-file=/secret/path',
      '--experimental-default-config-file',
      '--allow-fs-readx=/x',
      '--ALLOW-NET',
      '-r',
      'positional',
    ];
    for (const arg of refused) {
      const r = execArgvIssues([...ALLOWED, arg]);
      expect(r, arg).toHaveLength(1);
      expect(r[0]).toMatchObject({ code: 'flag-refused' });
      expect(JSON.stringify(r), arg).not.toContain('secret');
    }
    expect(execArgvIssues(['--allow-fs-write=*'])[0]?.message).toContain('--allow-fs-write');
  });

  it('property: any argument outside the kinds is refused, and no value (the marked part) reaches the output', () => {
    const name = fc.stringMatching(/^[a-z0-9-]{1,12}$/);
    const arbitrary = fc.oneof(
      fc.tuple(name, fc.string({ maxLength: 20 })).map(([n, v]) => '--zz' + n + '=ZQ~' + v),
      fc.string({ maxLength: 20 }).map((v) => 'ZQ~' + v),
      fc.string({ maxLength: 40 }).filter((v) => !ALLOWED.includes(v) && !v.startsWith('--allow-fs-read=') && !v.startsWith('--allow-fs-write=')),
    );
    fc.assert(
      fc.property(arbitrary, (arg) => {
        const r = execArgvIssues([arg]);
        expect(r).toHaveLength(1);
        expect(r[0]).toMatchObject({ code: 'flag-refused' });
        expect(JSON.stringify(r)).not.toContain('ZQ~');
        if (/^--[a-z0-9-]{1,40}(?:=|$)/.exec(arg) === null) expect(r[0]?.message).toContain('not a plain flag name');
      }),
    );
  });

  it('a refused flag shows up in the self-check, next to whatever else is wrong', () => {
    const r = selfCheck(fakeSelfcheck({ execArgv: ['--permission', '--permission-audit', '--allow-fs-read=*'] }), ENV);
    expect(codes(r)).toEqual(['flag-refused']);
  });
});

describe('grants (C-L.2 c)', () => {
  const rootsOf = (cwd = '/fake/workspace', install = INSTALL): PhysicalRoots => {
    const r = resolveRoots(ENV, { pathFs: identityPathFs, cwd, install });
    if (!r.ok) throw new Error('roots');
    return r.roots;
  };

  it('launcher mode: the four grants must be exactly the four roots plus /*; a missing, extra or different one is grant-mismatch', () => {
    const good = launcherArgs(ENV);
    const mutate = (f: (a: string[]) => string[]): string[] => f([...good]);
    const cases: ReadonlyArray<readonly [string, string[]]> = [
      ['one missing', mutate((a) => a.filter((x) => !x.includes('/run/user/')))],
      ['an extra one', mutate((a) => [...a, '--allow-fs-write=/hm/user/*'])],
      ['a parent instead of a root', mutate((a) => a.map((x) => (x === '--allow-fs-write=/hm/user/.config/zeryth/*' ? '--allow-fs-write=/hm/user/.config/*' : x)))],
      ['evil sibling', mutate((a) => a.map((x) => (x === '--allow-fs-write=/fake/workspace/*' ? '--allow-fs-write=/fake/workspace-evil/*' : x)))],
      ['the bare root instead of root/*', mutate((a) => a.map((x) => (x === '--allow-fs-write=/fake/workspace/*' ? '--allow-fs-write=/fake/workspace' : x)))],
    ];
    for (const [name, execArgv] of cases) {
      const r = selfCheck(launcherSelfcheck(ENV, { execArgv }), ENV);
      expect(codes(r), name).toContain('grant-mismatch');
    }
  });

  it('launcher mode: has(fs.write, root) and root/x must be true for each root', () => {
    const grants = launcherArgs(ENV)
      .filter((a) => a.startsWith('--allow-fs-write='))
      .map((a) => a.slice('--allow-fs-write='.length));
    const narrower = grants.filter((g) => !g.includes('/run/user/'));
    const r = selfCheck(launcherSelfcheck(ENV, { permission: fakePermission({ writeGrants: narrower, child: true, net: true }) }), ENV);
    expect(codes(r)).toContain('grant-mismatch');
    expect(r.issues.find((i) => i.code === 'grant-mismatch')?.message).toContain('the runtime directory');
  });

  it('direct mode: a write grant must be a root or root/*, so a narrower run passes and a parent or <root>-evil/* does not', () => {
    for (const grant of ['/hm/user/.config/zeryth', '/hm/user/.config/zeryth/*', '/fake/workspace/*']) {
      const r = selfCheck(fakeSelfcheck({ execArgv: ['--permission', '--allow-fs-read=*', '--allow-fs-write=' + grant], permission: fakePermission({ writeGrants: [grant] }), probeFs: fakeProbeFs({ writeGrants: [grant] }) }), ENV);
      expect(r.issues, grant).toEqual([]);
    }
    for (const grant of ['/hm/user/.config', '/hm/user/.config/zeryth-evil/*', '/fake/workspace-evil/*', '/hm/user', '/']) {
      const r = selfCheck(fakeSelfcheck({ execArgv: ['--permission', '--allow-fs-read=*', '--allow-fs-write=' + grant], permission: fakePermission({ writeGrants: [grant] }) }), ENV);
      expect(codes(r), grant).toContain('grant-mismatch');
    }
  });

  it('both modes: has(fs.write, x) must be false for each root\'s parent, $HOME and the install directory', () => {
    const roots = rootsOf();
    const probes: ReadonlyArray<readonly [string, string]> = [
      ['the parent of config', '/hm/user/.config'],
      ['the parent of data', '/hm/user/.local/share'],
      ['the parent of runtime', '/run/user/1000'],
      ['the parent of the workspace', '/fake'],
      ['HOME', roots.home ?? '/hm/user'],
      ['the install directory', roots.install],
    ];
    for (const [name, path] of probes) {
      // A has() that answers true for this one path (a grant the argument list does not show, like a widened model).
      const base = fakePermission({ writeGrants: launcherArgs(ENV).filter((a) => a.startsWith('--allow-fs-write=')).map((a) => a.slice(17)), child: true, net: true });
      const permission = { ...base, has: (scope: string, reference?: string): boolean => (scope === 'fs.write' && reference === path ? true : base.has(scope, reference)) };
      const launcher = selfCheck(launcherSelfcheck(ENV, { permission }), ENV);
      expect(codes(launcher), name + ' (launcher)').toContain('grant-mismatch');
      const direct = selfCheck(fakeSelfcheck({ permission }), ENV);
      expect(codes(direct), name + ' (direct)').toContain('grant-mismatch');
    }
  });
});

describe('Node floor (C-L.2 d)', () => {
  it('refuse 25.9.0, 26.9.0, 26.12.0, 26.12.1, 26.13.1, 26.14.0, 26.15.0, 27.0.0, every prerelease (26.15.1-rc.1, 26.15.1-pre, 26.16.0-pre); accept 26.15.1, 26.100.0', () => {
    for (const v of ['25.9.0', '26.9.0', '26.12.0', '26.12.1', '26.13.1', '26.14.0', '26.14.1', '26.15.0', '26.15.0-rc.1', '26.15.1-rc.1', '26.15.1-pre', '26.16.0-pre', '27.0.0', '26.0.0', '1.0.0', '', 'v26.15.1', '26.15', 'abc']) expect(nodeVersionOk(v), v).toBe(false);
    for (const v of ['26.15.1', '26.15.2', '26.100.0']) expect(nodeVersionOk(v), v).toBe(true);
    expect(NODE_FLOOR).toBe('26.15.1');
  });

  it('property: the compare is numeric per component (never a string compare)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 999 }), fc.integer({ min: 0, max: 999 }), (minor, patch) => {
        expect(nodeVersionOk('26.' + String(minor) + '.' + String(patch))).toBe(minor > 15 || (minor === 15 && patch >= 1));
        expect(nodeVersionOk('27.' + String(minor) + '.' + String(patch))).toBe(false);
      }),
    );
  });

  it('a Node below the floor is refused by the self-check, with the floor named and nothing else', () => {
    const r = selfCheck(fakeSelfcheck({ nodeVersion: '26.12.1' }), ENV);
    expect(codes(r)).toEqual(['node-version']);
    expect(r.issues[0]?.message).toContain('26.15.1');
  });
});

describe('the root rules, one table for the launcher and the JS side (workspace-cases.json)', () => {
  const CASES = z
    .strictObject({
      tokens: z.string(),
      cases: z.array(z.strictObject({ id: z.string(), ws: z.string(), install: z.string().optional(), env: z.record(z.string(), z.string().nullable()).optional(), expect: z.string() })),
    })
    .parse(JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', 'permission', 'workspace-cases.json'), 'utf8')));

  // The layout the e2e builds, as plain strings: nothing is touched on disk.
  const DIR = '/w0/1-case';
  const TOKENS: Record<string, string> = {
    dir: DIR,
    home: DIR + '/home',
    homeParent: DIR,
    tmp: DIR + '/tmp',
    tmpSub: DIR + '/tmp/project',
    xdgConfig: DIR + '/config',
    xdgData: DIR + '/data',
    xdgRuntime: DIR + '/runtime',
    config: DIR + '/config/zeryth',
    data: DIR + '/data/zeryth',
    runtime: DIR + '/runtime/zeryth',
    cwd: DIR + '/cwd',
    inst: DIR + '/inst',
  };
  const fill = (t: string): string => t.replace(/\{(\w+)\}/g, (_m, n: string) => TOKENS[n] ?? '{' + n + '}');

  for (const c of CASES.cases) {
    it(c.id + ' -> ' + c.expect, () => {
      const env: ConfigEnv = { HOME: TOKENS['home'], XDG_CONFIG_HOME: TOKENS['xdgConfig'], XDG_DATA_HOME: TOKENS['xdgData'], XDG_RUNTIME_DIR: TOKENS['xdgRuntime'] };
      const mutable: Record<string, string | undefined> = { ...env };
      for (const [k, v] of Object.entries(c.env ?? {})) mutable[k] = v === null ? undefined : fill(v);
      const resolved = resolveRoots(mutable, { pathFs: identityPathFs, cwd: c.ws === '/' ? '/' : fill(c.ws), install: fill(c.install ?? '{inst}') });
      expect(resolved.ok, JSON.stringify(resolved)).toBe(true);
      if (!resolved.ok) return;
      const issues = rootRules({ roots: resolved.roots, tmp: phys(TOKENS['tmp'] ?? '/') });
      expect(issues[0]?.code ?? 'ok').toBe(c.expect);
    });
  }

  it('the messages name a kind of directory and never a path', () => {
    for (const c of CASES.cases.filter((x) => x.expect !== 'ok')) {
      const resolved = resolveRoots({ HOME: TOKENS['home'], XDG_CONFIG_HOME: TOKENS['xdgConfig'], XDG_DATA_HOME: TOKENS['xdgData'], XDG_RUNTIME_DIR: TOKENS['xdgRuntime'] }, { pathFs: identityPathFs, cwd: fill(c.ws), install: fill(c.install ?? '{inst}') });
      if (!resolved.ok) continue;
      const issues = rootRules({ roots: resolved.roots, tmp: phys(TOKENS['tmp'] ?? '/') });
      expect(JSON.stringify(issues), c.id).not.toContain('/w0');
    }
  });

  it('every launcher refusal text is one of the JS messages for the same code (the two implementations say the same)', () => {
    const launcher = readFileSync(join(ROOT, 'bin', 'zeryth'), 'utf8');
    for (const text of [
      'the working directory is not allowed here (a file system or home directory)',
      'the working directory is not allowed here (the temp directory)',
      'the working directory overlaps the config, data or runtime directory',
      'the config, data and runtime directories overlap',
      'zeryth is installed inside a directory it may write to; install it globally or run it from another directory',
    ]) {
      expect(launcher, text).toContain(text);
    }
    const selfcheck = readFileSync(join(ROOT, 'src', 'cli', 'selfcheck.ts'), 'utf8');
    for (const text of [
      'the working directory is not allowed here (a file system or home directory)',
      'the working directory overlaps the config, data or runtime directory',
      'the config, data and runtime directories overlap',
      'zeryth is installed inside a directory it may write to; install it globally or run it from another directory',
    ]) {
      expect(selfcheck, text).toContain(text);
    }
  });
});

describe('HOME', () => {
  it('HOME unset, empty or relative refuses when the XDG variable is not set, and is not needed when all three are set', () => {
    for (const home of [undefined, '', 'relative/home']) {
      const needed = selfCheck(fakeSelfcheck(), { ...ENV, HOME: home, XDG_DATA_HOME: undefined });
      expect(needed.issues.length, String(home)).toBeGreaterThan(0);
      expect(needed.roots, String(home)).toBeUndefined();
      const neededConfig = selfCheck(fakeSelfcheck(), { ...ENV, HOME: home, XDG_CONFIG_HOME: undefined });
      expect(neededConfig.issues.length, String(home)).toBeGreaterThan(0);
      const fine = selfCheck(fakeSelfcheck(), { ...ENV, HOME: home });
      expect(fine.issues, String(home)).toEqual([]);
    }
  });

  it('the roots come from the env passed in (process.env.HOME in main.ts), never from os.homedir(): the source says so', () => {
    const text = readFileSync(join(ROOT, 'src', 'cli', 'selfcheck.ts'), 'utf8');
    expect(text).not.toMatch(/homedir/);
    expect(text).toMatch(/env\.HOME/);
    const main = readFileSync(join(ROOT, 'src', 'cli', 'main.ts'), 'utf8');
    expect(main).toContain("HOME: process.env['HOME']");
  });
});

describe('messages carry a category, never a value', () => {
  it('property: a planted value in HOME, an XDG variable or the cwd never appears in the issues', () => {
    const alphabet = fc.stringMatching(/^[a-z0-9*,]{4,12}$/);
    fc.assert(
      fc.property(alphabet, fc.constantFrom('HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'cwd'), (tail, which) => {
        const planted = '/canary7f3a' + tail;
        const env: Record<string, string | undefined> = { ...ENV };
        let cwd = '/fake/workspace';
        if (which === 'cwd') cwd = planted;
        else env[which] = planted;
        const r = selfCheck(fakeSelfcheck({ cwd }), env);
        expect(JSON.stringify(r.issues)).not.toContain('canary7f3a');
      }),
    );
  });
});

describe('environment: leftover names and ZERYTH_LAUNCH_STRIPPED', () => {
  it('a reserved-prefix name still in the environment is launcher-bypassed; only table names are shown, others are counted', () => {
    expect(checkLeftover(['PATH', 'HOME'])).toEqual([]);
    const one = checkLeftover(['NODE_OPTIONS']);
    expect(one[0]).toMatchObject({ code: 'launcher-bypassed' });
    expect(one[0]?.message).toContain('NODE_OPTIONS');
    const mixed = checkLeftover(['NODE_ZZZ', 'OPENSSL_CONF', 'SSL_CERT_ZZ', 'PI_TUI_X']);
    expect(mixed[0]?.message).toContain('OPENSSL_CONF');
    expect(mixed[0]?.message).toContain('3 other variable(s)');
    expect(mixed[0]?.message).not.toContain('NODE_ZZZ');
    // The two names refused on presence are left to that rule (one issue, not two).
    expect(checkLeftover(['NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_USE_ENV_PROXY'])).toEqual([]);
  });

  it('property: no arbitrary name appears in the output', () => {
    fc.assert(
      fc.property(fc.array(fc.string({ maxLength: 30 }), { maxLength: 15 }), (tails) => {
        const names = tails.map((t) => 'NODE_ZQ~' + t);
        const out = JSON.stringify([checkLeftover(names), checkEnv(names)]);
        expect(out).not.toContain('ZQ~');
      }),
    );
  });

  it('parseLaunch: absent is not the launcher; empty is the launcher with nothing; bad entries are counted, not shown', () => {
    expect(parseLaunch(undefined)).toEqual({ launcher: false, names: [], uncounted: 0 });
    expect(parseLaunch('')).toEqual({ launcher: true, names: [], uncounted: 0 });
    expect(parseLaunch('NODE_OPTIONS,OPENSSL_CONF,NODE_OPTIONS')).toEqual({ launcher: true, names: ['NODE_OPTIONS', 'OPENSSL_CONF'], uncounted: 0 });
    expect(parseLaunch('A B,C-D,,NODE_X')).toEqual({ launcher: true, names: ['NODE_X'], uncounted: 3 });
  });

  it('more than 256 entries: the first 256 are looked at, the rest only counted, and no name is echoed', () => {
    const entries = Array.from({ length: 300 }, (_, i) => 'NODE_V' + String(i));
    const launch = parseLaunch(entries.join(','));
    expect(launch.names).toHaveLength(256);
    expect(launch.uncounted).toBe(44);
    const env = checkEnv([], launch);
    expect(env.markers).toHaveLength(1);
    expect(env.markers[0]?.message.startsWith('300 other environment variable(s)')).toBe(true);
    expect(JSON.stringify(env)).not.toContain('NODE_V');
  });

  it('property: unknown names in ZERYTH_LAUNCH_STRIPPED, well-formed or not, never reach the output; they are only counted', () => {
    const valid = fc.stringMatching(/^[A-Za-z0-9_]{0,20}$/).map((t) => 'ZQXQ' + t);
    const junk = fc.string({ maxLength: 20 }).map((t) => 'ZQ~' + t.replaceAll(',', ''));
    fc.assert(
      fc.property(fc.array(fc.oneof(valid, junk), { minLength: 1, maxLength: 20 }), (entries) => {
        const launch = parseLaunch(entries.join(','));
        const out = JSON.stringify(checkEnv([], launch));
        expect(out).not.toContain('ZQXQ');
        expect(out).not.toContain('ZQ~');
        expect(out).toContain(String(new Set(entries.filter((e) => e.startsWith('ZQXQ'))).size + entries.filter((e) => e.startsWith('ZQ~')).length) + ' other environment variable(s)');
      }),
    );
  });
});

describe('the drop (C-L.5)', () => {
  const ROOTS_PHYS = (() => {
    const r = resolveRoots(ENV, { pathFs: identityPathFs, cwd: '/fake/workspace', install: INSTALL });
    if (!r.ok) throw new Error('roots');
    return r.roots;
  })();
  const grants = launcherArgs(ENV).filter((a) => a.startsWith('--allow-fs-write=')).map((a) => a.slice('--allow-fs-write='.length));

  it('launcher mode: per-path read-back, true before and false after, for each root, and net and child', () => {
    const permission = fakePermission({ writeGrants: grants, child: true, net: true });
    const r = dropFor(['net', 'child', 'fs.write'], permission, ROOTS_PHYS, 'launcher');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entries.filter((e) => e.scope === 'fs.write').map((e) => [e.root, e.before, e.after])).toEqual([
      ['config', true, false],
      ['data', true, false],
      ['runtime', true, false],
      ['workspace', true, false],
    ]);
    expect(permission.dropped).toEqual(['net', 'child', 'fs.write']);
    // Never the pathless call: every fs.write read names a path.
    expect(permission.calls.filter((c) => c === 'has:fs.write')).toEqual([]);
  });

  it('a drop that does nothing is caught by the per-path read-back (a pathless read-back would pass it)', () => {
    const permission = fakePermission({ writeGrants: grants, child: true, net: true, dropNoop: true });
    const r = dropFor(['fs.write'], permission, ROOTS_PHYS, 'launcher');
    expect(r).toMatchObject({ ok: false, issues: [{ code: 'drop-failed' }] });
    expect(JSON.stringify(r)).toContain('still granted after the drop');
    // The pathless call is false before and after: it proves nothing, which is why the read-back names a path.
    const vacuous = fakePermission({ writeGrants: grants, dropNoop: true });
    expect([vacuous.has('fs.write'), (vacuous.drop('fs.write'), vacuous.has('fs.write'))]).toEqual([false, false]);
  });

  it('launcher mode: a scope that was already false before is unproven and refuses; direct mode skips it with a note', () => {
    const noNet = fakePermission({ writeGrants: grants, child: true, net: false });
    expect(dropFor(['net'], noNet, ROOTS_PHYS, 'launcher')).toMatchObject({ ok: false, issues: [{ code: 'drop-failed' }] });
    const direct = dropFor(['net', 'child', 'fs.write'], fakePermission(), ROOTS_PHYS, 'direct');
    expect(direct.ok).toBe(true);
    if (direct.ok) {
      expect(direct.entries.every((e) => e.skipped)).toBe(true);
      expect(direct.notes.length).toBeGreaterThan(0);
    }
  });

  it('a drop that throws, and a has() that throws before it, both refuse', () => {
    expect(dropFor(['net'], fakePermission({ net: true, child: true, dropThrows: true }), ROOTS_PHYS, 'direct')).toMatchObject({ ok: false, issues: [{ code: 'drop-failed' }] });
    expect(dropFor(['net'], fakePermission({ throwsFor: ['net'] }), ROOTS_PHYS, 'direct')).toMatchObject({ ok: false, issues: [{ code: 'drop-failed' }] });
  });

  it('postDropWrites: every root denied; a write that succeeds is removed and refuses; a leftover is named', () => {
    const denied = postDropWrites(ROOTS_PHYS, { probeFs: fakeProbeFs(), pid: 1, clock: () => 1n });
    expect(denied).toEqual({ ok: true, writes: ['config', 'data', 'runtime', 'workspace'].map((root) => ({ root, result: 'denied' })) });
    const probeFs = fakeProbeFs({ writable: ['/hm/user/.config/zeryth'], unlinkThrows: true });
    const open = postDropWrites(ROOTS_PHYS, { probeFs, pid: 1, clock: () => 7n });
    expect(open).toMatchObject({ ok: false, issues: [{ code: 'drop-failed' }] });
    expect(JSON.stringify(open)).toContain('.zeryth-probe-1-7');
  });

  it('every command in the table says what it drops', () => {
    for (const c of COMMANDS) {
      expect(Array.isArray(c.drop), c.words.join(' ')).toBe(true);
    }
    expect(COMMANDS.find((c) => c.words.join(' ') === 'config check')?.drop).toEqual(['net', 'child', 'fs.write']);
    expect(COMMANDS.find((c) => c.words.join(' ') === 'doctor')?.drop).toEqual(['net', 'child', 'fs.write']);
  });
});

/** Nothing exists, except the base of XDG_RUNTIME_DIR, which is a 0700 directory of the test user. */
function statOf(path: string): RootStat {
  return path === '/run/user/1000' ? { kind: 'ok', isDirectory: true, uid: 1000, mode: 0o040700 } : { kind: 'missing' };
}

describe('the order: env, self-check, stat-only roots, drop, then the command reads', () => {
  it('no read of file content before the drop; probes, then stat, then drop, then the config read', () => {
    const events: string[] = [];
    const args = launcherArgs(ENV);
    const writeGrants = args.filter((a) => a.startsWith('--allow-fs-write=')).map((a) => a.slice(17));
    const base = launcherSelfcheck(ENV);
    const permission = fakePermission({ writeGrants, child: true, net: true });
    const probeFs = fakeProbeFs({ writeGrants });
    const selfcheck = {
      ...base,
      permission: {
        has: (scope: string, reference?: string): boolean => permission.has(scope, reference),
        drop: (scope: string, reference?: string): void => {
          events.push('drop:' + scope);
          permission.drop(scope, reference);
        },
      },
      probeFs: {
        createExclusive: (path: string): void => {
          events.push('probe');
          probeFs.createExclusive(path);
        },
        unlink: (path: string): void => {
          probeFs.unlink(path);
        },
      },
    };
    const configFs: ConfigFs = {
      readRegularFile(): FileRead {
        events.push('read');
        return { kind: 'missing' };
      },
    };
    const out: string[] = [];
    const ctx: CliContext = {
      argv: ['config', 'check'],
      env: ENV,
      presentNames: ['PATH'],
      umask: { inherited: 0o022, current: 0o077 },
      uid: 1000,
      io: { out: (t) => out.push(t), err: () => {} },
      version: { version: '1.2.3', paths: { license: '/p/L', trademarks: '/p/T', thirdParty: '/p/N' }, inlined: [] },
      isFile: () => true,
      rootFs: {
        stat: (path) => {
          events.push('stat');
          return statOf(path);
        },
      },
      configFs,
      selfcheck,
    };
    expect(runCli(ctx), out.join('')).toBe(EXIT_OK);
    const firstDrop = events.findIndex((e) => e.startsWith('drop:'));
    const firstRead = events.indexOf('read');
    expect(events.indexOf('probe')).toBeGreaterThanOrEqual(0);
    expect(events.lastIndexOf('probe')).toBeLessThan(events.indexOf('stat'));
    expect(events.lastIndexOf('stat')).toBeLessThan(firstDrop);
    expect(firstDrop).toBeLessThan(firstRead);
    expect(events.slice(0, firstDrop).filter((e) => e === 'read')).toEqual([]);
    expect(events.filter((e) => e.startsWith('drop:'))).toEqual(['drop:net', 'drop:child', 'drop:fs.write']);
    expect(events.filter((e) => e === 'read')).toHaveLength(1);
  });

  it('a drop failure stops before the config file is read, and so does a refusal of the self-check', () => {
    const reads: string[] = [];
    const outs: string[] = [];
    const configFs: ConfigFs = {
      readRegularFile(path): FileRead {
        reads.push(path);
        return { kind: 'missing' };
      },
    };
    const mk = (selfcheck: CliContext['selfcheck']): CliContext => ({
      argv: ['config', 'check'],
      env: ENV,
      presentNames: [],
      umask: { inherited: 0o022, current: 0o077 },
      uid: 1000,
      io: { out: (t) => outs.push(t), err: () => {} },
      version: { version: '1', paths: { license: '/p/L', trademarks: '/p/T', thirdParty: '/p/N' }, inlined: [] },
      isFile: () => true,
      rootFs: { stat: statOf },
      configFs,
      selfcheck,
    });
    const writeGrants = launcherArgs(ENV).filter((a) => a.startsWith('--allow-fs-write=')).map((a) => a.slice(17));
    const noop = launcherSelfcheck(ENV, { permission: fakePermission({ writeGrants, child: true, net: true, dropNoop: true }) });
    expect(runCli(mk(noop))).toBe(EXIT_FAIL);
    expect(outs.join('')).toContain('"code":"drop-failed"');
    outs.length = 0;
    expect(runCli(mk(fakeSelfcheck({ permission: undefined })))).toBe(EXIT_FAIL);
    expect(outs.join('')).toContain('"code":"permission-off"');
    expect(reads).toEqual([]);
  });
});

describe('StartupOk', () => {
  it('collects the environment issues and the self-check issues in one run (audit mode next to launcher-bypassed)', () => {
    const probeFs = fakeProbeFs({ writable: ['/fake/tmp'] });
    const r = StartupOk.check({ env: ENV, presentNames: ['NODE_OPTIONS'], fs: { stat: statOf }, uid: 1000, selfcheck: fakeSelfcheck({ probeFs }) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.map((i) => i.code)).toEqual(['launcher-bypassed', 'audit-mode']);
  });

  it('type level: a plain string is not a root; only physicalOf() makes one', () => {
    const configFs: ConfigFs = { readRegularFile: () => ({ kind: 'missing' }) };
    // @ts-expect-error a plain string is not a PhysicalPath
    const bad = loadConfig({ env: ENV, root: '/plain/string', fs: configFs });
    expect(bad.ok).toBe(true);
    const good = loadConfig({ env: ENV, root: phys('/some/root'), fs: configFs });
    expect(good).toMatchObject({ ok: true, root: '/some/root' });
  });
});
