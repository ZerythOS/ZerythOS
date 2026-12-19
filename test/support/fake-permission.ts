// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// A fake of everything the self-check touches (src/cli/selfcheck.ts), so a unit test reaches every branch without a real
// Node permission model: the permission API over a list of write grants, a probe file system that denies a create outside
// them, and a path file system where every path is a directory and is its own physical path.
//
// fakeSelfcheck() is a start that passes the self-check in direct mode with no write grant; each test changes what it
// is about. The spy fields record every call, in order, so a test can assert what happened before the drop.
import type { ConfigEnv, PhysicalFs } from '../../src/config/index.ts';
import { type PermissionApi, type ProbeFs, type SelfCheckContext, resolveRoots, rootList } from '../../src/cli/selfcheck.ts';

export interface PermissionSpy extends PermissionApi {
  readonly calls: string[];
  readonly dropped: string[];
}

export interface FakePermissionOptions {
  /** The values after `--allow-fs-write=`. A grant `<root>/*` or `<root>` covers <root> and what is below it. */
  readonly writeGrants?: readonly string[];
  readonly child?: boolean;
  readonly net?: boolean;
  /** Scopes that read true although they must not (audit-like or widened). */
  readonly extraScopes?: readonly string[];
  /** has() throws for these scopes. */
  readonly throwsFor?: readonly string[];
  /** drop() throws. */
  readonly dropThrows?: boolean;
  /** drop() does nothing (a removed or broken drop call). */
  readonly dropNoop?: boolean;
  /** Pretend the model is in audit mode: has() says no everywhere (a write grant is never reported) while writes succeed. */
  readonly audit?: boolean;
}

function covers(grant: string, path: string): boolean {
  const base = grant.endsWith('/*') ? grant.slice(0, -2) : grant;
  return path === base || path.startsWith(base + '/');
}

export function fakePermission(opts: FakePermissionOptions = {}): PermissionSpy {
  let grants = [...(opts.writeGrants ?? [])];
  const scopes = new Map<string, boolean>([
    ['child', opts.child ?? false],
    ['net', opts.net ?? false],
    ...(opts.extraScopes ?? []).map((s) => [s, true] as const),
  ]);
  const calls: string[] = [];
  const dropped: string[] = [];
  return {
    calls,
    dropped,
    has(scope, reference) {
      calls.push('has:' + scope + (reference === undefined ? '' : ':' + reference));
      if (opts.throwsFor?.includes(scope) === true) throw new Error('has failed');
      if (scope === 'fs.write') {
        if (opts.audit === true) return false;
        // Without a path, a wildcard grant answers false (the reason a read-back must name a path).
        if (reference === undefined) return grants.some((g) => !g.endsWith('/*'));
        return grants.some((g) => covers(g, reference));
      }
      return scopes.get(scope) ?? false;
    },
    drop(scope) {
      calls.push('drop:' + scope);
      if (opts.dropThrows === true) throw new Error('drop failed');
      dropped.push(scope);
      if (opts.dropNoop === true) return;
      if (scope === 'fs.write') grants = [];
      else scopes.set(scope, false);
    },
  };
}

export interface FakeProbeFs extends ProbeFs {
  readonly created: string[];
  readonly unlinked: string[];
}

export interface FakeProbeOptions {
  /** Directories where a create succeeds (a widened grant, or audit mode). */
  readonly writable?: readonly string[];
  /** Every create fails with this code instead of ERR_ACCESS_DENIED. */
  readonly code?: string;
  /** unlink throws. */
  readonly unlinkThrows?: boolean;
  readonly writeGrants?: readonly string[];
  /** When given, a create that the grants would allow is denied once this permission has dropped fs.write. */
  readonly permission?: PermissionSpy;
}

function coded(code: string): Error {
  return Object.assign(new Error(code), { code });
}

export function fakeProbeFs(opts: FakeProbeOptions = {}): FakeProbeFs {
  const created: string[] = [];
  const unlinked: string[] = [];
  return {
    created,
    unlinked,
    createExclusive(path) {
      const dir = path.slice(0, path.lastIndexOf('/')) || '/';
      if (opts.code !== undefined) throw coded(opts.code);
      const dropped = opts.permission?.dropped.includes('fs.write') === true;
      const open = (opts.writable ?? []).some((w) => dir === w || dir.startsWith(w + '/')) || (!dropped && (opts.writeGrants ?? []).some((g) => covers(g, dir)));
      if (!open) throw coded('ERR_ACCESS_DENIED');
      created.push(path);
    },
    unlink(path) {
      unlinked.push(path);
      if (opts.unlinkThrows === true) throw coded('EPERM');
    },
  };
}

/** Every path is a directory and its own physical path. */
export const identityPathFs: PhysicalFs = { isDirectory: () => true, realpath: (p) => p };

export interface FakeSelfcheckOptions {
  readonly permission?: PermissionApi | undefined;
  readonly probeFs?: ProbeFs;
  readonly pathFs?: PhysicalFs;
  readonly execArgv?: readonly string[];
  readonly cwd?: string;
  readonly install?: string;
  readonly nodeVersion?: string;
  readonly launchStripped?: string | undefined;
  readonly tempDir?: () => string;
}

/** A context that passes the self-check in direct mode with no write grants and the permission model reporting nothing granted. */
export function fakeSelfcheck(over: FakeSelfcheckOptions = {}): SelfCheckContext {
  let tick = 0n;
  return {
    permission: 'permission' in over ? over.permission : fakePermission(),
    execArgv: over.execArgv ?? ['--permission', '--allow-fs-read=*'],
    probeFs: over.probeFs ?? fakeProbeFs(),
    pathFs: over.pathFs ?? identityPathFs,
    cwd: over.cwd ?? '/fake/workspace',
    install: over.install ?? '/fake/install/node_modules/zerythos',
    nodeVersion: over.nodeVersion ?? '26.15.0',
    launchStripped: 'launchStripped' in over ? over.launchStripped : undefined,
    pid: 4242,
    clock: () => {
      tick += 1n;
      return tick;
    },
    tempDir: over.tempDir ?? (() => '/fake/tmp'),
  };
}

/** The four path variables of the running test process, as main.ts passes them. */
export function processEnv(): ConfigEnv {
  return {
    HOME: process.env['HOME'],
    XDG_CONFIG_HOME: process.env['XDG_CONFIG_HOME'],
    XDG_DATA_HOME: process.env['XDG_DATA_HOME'],
    XDG_RUNTIME_DIR: process.env['XDG_RUNTIME_DIR'],
  };
}

/** The flags the launcher gives node, for the physical roots of `env`. */
export function launcherArgs(env: ConfigEnv, cwd = '/fake/workspace', install = '/fake/install/node_modules/zerythos'): string[] {
  const r = resolveRoots(env, { pathFs: identityPathFs, cwd, install });
  if (!r.ok) throw new Error('roots do not resolve: ' + JSON.stringify(r.issues));
  return [
    '--permission',
    '--allow-fs-read=*',
    ...rootList(r.roots).map(([, p]) => '--allow-fs-write=' + p + '/*'),
    '--allow-child-process',
    '--allow-net',
    '--disable-warning=ExperimentalWarning',
    '--disable-warning=PERM0002',
  ];
}

/** A context that looks like a launcher run: the four wildcard grants, child and net granted, ZERYTH_LAUNCH_STRIPPED set. */
export function launcherSelfcheck(env: ConfigEnv, over: FakeSelfcheckOptions = {}): SelfCheckContext {
  const execArgv = over.execArgv ?? launcherArgs(env, over.cwd, over.install);
  const grants = execArgv.filter((a) => a.startsWith('--allow-fs-write=')).map((a) => a.slice('--allow-fs-write='.length));
  const permission = fakePermission({ writeGrants: grants, child: true, net: true });
  return fakeSelfcheck({
    permission,
    probeFs: fakeProbeFs({ writeGrants: grants, permission }),
    launchStripped: '',
    ...over,
    execArgv,
  });
}
