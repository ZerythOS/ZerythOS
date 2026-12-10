// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// The permission self-check (P1-02): proof, from inside the process and by real calls, that Node's permission model is on
// and shaped as the launcher meant it. Pure with injected effects (the permission API, a probe file system, a path file
// system), so a unit test reaches every branch.
//
//   1. the roots (config, data, runtime, workspace) as one physical path each and the rules on them, which are the
//      launcher's rules again: workspace-refused, roots-overlap, root-chars, install-writable;
//   2. the Node version against one floor, compared number by number;
//   3. every argument Node was started with must be of an allowed kind;
//   4. real write probes: a new file in the temp directory, in $HOME and in the install's dist directory must be denied.
//      has() alone is not enough: under audit mode has() says no and the write succeeds;
//   5. has() is false for the scopes zeryth never takes (addon, worker, wasi, inspector, ffi, openssl.store);
//   6. the write grants: in launcher mode exactly the four roots, in direct mode no wider than the four roots; never a
//      parent, $HOME or the install directory.
// Every refusal message names a kind of directory or a flag name from a fixed table, never a value from the environment.
//
// This file is the only one in the bundle that imports `node:os`, and it imports exactly `tmpdir`: the probe must go where
// Node's own consumers write. scripts/build.mjs checks the import per input, and test/security/L-2 pins the shape of it.
import { tmpdir } from 'node:os';
import {
  type ConfigEnv,
  type ConfigIssue,
  type PathProblem,
  type PhysicalFs,
  type PhysicalPath,
  type RuntimeSource,
  pathProblem,
  physicalOf,
  resolveConfigRoot,
  resolveDataRoot,
  resolveRuntimeRoot,
  within,
} from '../config/index.ts';

/** One floor, three places: here, `engines.node` in package.json and every Node pin in the CI workflow (a test compares them). */
export const NODE_FLOOR = '26.14.0';

/** Scopes zeryth never takes: has() must be false for each. Not `fs.vfs`: no scope name proves it on this Node. */
export const SCOPES_NEVER = ['addon', 'worker', 'wasi', 'inspector', 'ffi', 'openssl.store'] as const;

export interface PermissionApi {
  has(scope: string, reference?: string): boolean;
  drop(scope: string, reference?: string): void;
}

/** The two file calls the probes need. `createExclusive` is open(path, 'wx', 0600) plus close; either call may throw with a `code`. */
export interface ProbeFs {
  createExclusive(path: string): void;
  unlink(path: string): void;
}

export interface SelfCheckContext {
  /** process.permission: undefined when Node was not started with --permission. */
  readonly permission: PermissionApi | undefined;
  readonly execArgv: readonly string[];
  readonly probeFs: ProbeFs;
  readonly pathFs: PhysicalFs;
  /** process.cwd(): physical, the kernel resolved it. */
  readonly cwd: string;
  /** The directory that holds dist/: the installation. Physical, Node resolved it when it loaded the entry. */
  readonly install: string;
  /** process.versions.node */
  readonly nodeVersion: string;
  /** ZERYTH_LAUNCH_STRIPPED, raw: undefined when zeryth was not started by the launcher. */
  readonly launchStripped: string | undefined;
  readonly pid: number;
  readonly clock: () => bigint;
  /** Where the temp probe goes. Default: os.tmpdir(), the place Node's own consumers use. */
  readonly tempDir?: () => string;
}

export interface PhysicalRoots {
  readonly config: PhysicalPath;
  readonly data: PhysicalPath;
  readonly runtime: PhysicalPath;
  readonly workspace: PhysicalPath;
  readonly install: PhysicalPath;
  readonly runtimeSource: RuntimeSource;
  /** XDG_RUNTIME_DIR itself, physical, when it is the runtime root's source. */
  readonly runtimeBase: PhysicalPath | undefined;
  /** $HOME and the temp directory, physical, when they could be resolved: only for the workspace rule and the probes. */
  readonly home: PhysicalPath | undefined;
}

export type RootKind = 'config' | 'data' | 'runtime' | 'workspace';
export const ROOT_KINDS: readonly RootKind[] = ['config', 'data', 'runtime', 'workspace'];

export function rootList(r: PhysicalRoots): ReadonlyArray<readonly [RootKind, PhysicalPath]> {
  return [
    ['config', r.config],
    ['data', r.data],
    ['runtime', r.runtime],
    ['workspace', r.workspace],
  ];
}

export function errnoOf(e: unknown): string {
  if (typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(e.code)) return e.code;
  return 'UNKNOWN';
}

// --- the Node floor ------------------------------------------------------------------------------------------------------

function parts(version: string): readonly [number, number, number] | undefined {
  const m = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:[-+].*)?$/.exec(version);
  if (m === null) return undefined;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Major 26 and at least NODE_FLOOR, compared per component as numbers (a string compare puts 26.9.0 above 26.14.0). */
export function nodeVersionOk(version: string): boolean {
  const have = parts(version);
  const floor = parts(NODE_FLOOR);
  if (have === undefined || floor === undefined) return false;
  if (have[0] !== floor[0]) return false;
  if (have[1] !== floor[1]) return have[1] > floor[1];
  return have[2] >= floor[2];
}

// --- roots and the rules on them -----------------------------------------------------------------------------------------

const KIND_TEXT: Readonly<Record<RootKind | 'home', string>> = {
  config: 'the config directory',
  data: 'the data directory',
  runtime: 'the runtime directory',
  workspace: 'the working directory',
  home: 'the HOME directory',
};

function problemIssue(kind: RootKind | 'home', problem: PathProblem | { readonly code: string }): ConfigIssue {
  const path = 'roots.' + kind;
  if (problem === 'characters') return { path, code: 'root-chars', message: KIND_TEXT[kind] + ' contains a *, a comma or a newline' };
  if (typeof problem === 'object') {
    return { path, code: 'root-unreadable', message: KIND_TEXT[kind] + ' cannot be resolved to a physical path (' + problem.code + '): refusing to start' };
  }
  return { path, code: 'root-invalid', message: KIND_TEXT[kind] + ' is not an absolute path of plain names' };
}

/** The issue for a failed physicalOf(): the problem kind, or the error code of the look-up that failed. */
function failureIssue(kind: RootKind | 'home', r: Exclude<ReturnType<typeof physicalOf>, { ok: true }>): ConfigIssue {
  return problemIssue(kind, r.problem === 'unresolvable' ? { code: r.code } : r.problem);
}

export type RootsResolution = { readonly ok: true; readonly roots: PhysicalRoots } | { readonly ok: false; readonly issues: readonly ConfigIssue[] };

/**
 * Resolve the four roots, each once, to a physical path: the lexical rule of paths.ts first (same issues and codes as
 * ever), then the character rules on the variable the user wrote, then the physical form, then the same character rules on
 * that. Nothing is created and no file is read.
 */
export function resolveRoots(env: ConfigEnv, ctx: Pick<SelfCheckContext, 'pathFs' | 'cwd' | 'install'>): RootsResolution {
  const issues: ConfigIssue[] = [];
  const config = resolveConfigRoot(env);
  if (!config.ok) issues.push({ path: '', code: 'root', message: config.error });
  const data = resolveDataRoot(env);
  if (!data.ok) issues.push({ path: 'roots.data', code: 'root-invalid', message: data.error });
  const runtime = resolveRuntimeRoot(env);
  if (!runtime.ok && runtime.variable !== undefined) issues.push({ path: 'roots.runtime', code: 'root-invalid', message: runtime.error });
  if (!config.ok || !data.ok || !runtime.ok) return { ok: false, issues };

  const inputs: ReadonlyArray<readonly [RootKind, string | undefined]> = [
    ['config', env.XDG_CONFIG_HOME],
    ['data', env.XDG_DATA_HOME],
    ['runtime', env.XDG_RUNTIME_DIR],
  ];
  for (const [kind, xdg] of inputs) {
    const fromHome = kind !== 'runtime' && (xdg === undefined || xdg === '');
    const value = fromHome ? env.HOME : xdg;
    if (value === undefined || value === '') continue;
    const problem = pathProblem(value);
    if (problem !== undefined) issues.push(problemIssue(fromHome ? 'home' : kind, problem));
  }
  if (issues.length > 0) return { ok: false, issues };

  const physical = (kind: RootKind, path: string): PhysicalPath | undefined => {
    const r = physicalOf(path, ctx.pathFs);
    if (r.ok) return r.path;
    issues.push(failureIssue(kind, r));
    return undefined;
  };
  const cfg = physical('config', config.root);
  const dat = physical('data', data.root);
  const run = physical('runtime', runtime.root);
  // XDG_RUNTIME_DIR itself must resolve too: a base that cannot be looked up is never read as "unset".
  const base = runtime.base === undefined ? undefined : physicalOf(runtime.base, ctx.pathFs);
  if (base !== undefined && !base.ok && run !== undefined) issues.push(failureIssue('runtime', base));
  const cwd = physicalOf(ctx.cwd, TRUSTED);
  if (!cwd.ok) issues.push(failureIssue('workspace', cwd));
  const inst = physicalOf(ctx.install, TRUSTED);
  if (!inst.ok) issues.push({ path: 'install', code: 'root-invalid', message: 'the installation directory is not an absolute path of plain names' });
  const home = env.HOME === undefined || pathProblem(env.HOME) !== undefined ? undefined : physicalOf(env.HOME, ctx.pathFs);
  if (cfg === undefined || dat === undefined || run === undefined || !cwd.ok || !inst.ok || issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    roots: {
      config: cfg,
      data: dat,
      runtime: run,
      workspace: cwd.path,
      install: inst.path,
      runtimeSource: runtime.source,
      runtimeBase: base?.ok === true ? base.path : undefined,
      home: home?.ok === true ? home.path : undefined,
    },
  };
}

/** Values the kernel or Node already made physical (process.cwd(), the path of the main module): checked, not looked up. */
const TRUSTED: PhysicalFs = { isDirectory: () => true, realpath: (p) => p };

export interface RootRuleInput {
  readonly roots: PhysicalRoots;
  /** The temp directory, physical, when it could be resolved. */
  readonly tmp: PhysicalPath | undefined;
}

/**
 * The launcher's root rules on physical paths, in its order. The workspace is never `/`, $HOME or an ancestor of it, the temp
 * directory itself, or anything that contains or sits inside the config, data or runtime root. Config, data and runtime do
 * not overlap, except the runtime root `<data>/run`. Nothing zeryth runs is writable by zeryth: the install directory
 * does not equal, contain or sit inside any write root.
 */
export function rootRules(input: RootRuleInput): readonly ConfigIssue[] {
  const { roots, tmp } = input;
  const out: ConfigIssue[] = [];
  const refused = (message: string): void => {
    out.push({ path: 'roots.workspace', code: 'workspace-refused', message });
  };
  const ws = roots.workspace;
  if (ws === '/' || (roots.home !== undefined && within(roots.home, ws))) refused('the working directory is not allowed here (a file system or home directory)');
  else if (tmp !== undefined && ws === tmp) refused('the working directory is not allowed here (the temp directory)');
  else if ([roots.config, roots.data, roots.runtime].some((r) => within(ws, r) || within(r, ws))) {
    refused('the working directory overlaps the config, data or runtime directory');
  }
  const { config: c, data: d, runtime: r } = roots;
  const overlap = within(c, d) || within(d, c) || within(c, r) || within(r, c) || ((within(r, d) || within(d, r)) && r !== d + '/run');
  if (overlap) out.push({ path: 'roots', code: 'roots-overlap', message: 'the config, data and runtime directories overlap' });
  if ([c, d, r, ws].some((w) => within(roots.install, w) || within(w, roots.install))) {
    out.push({ path: 'install', code: 'install-writable', message: 'zeryth is installed inside a directory it may write to; install it globally or run it from another directory' });
  }
  return out;
}

// --- node arguments ------------------------------------------------------------------------------------------------------

const ARGS_EXACT: ReadonlySet<string> = new Set([
  '--permission',
  '--allow-child-process',
  '--allow-net',
  '--disable-warning=ExperimentalWarning',
  '--disable-warning=PERM0002',
]);

/** The flag name to show for a refused argument, or undefined when it is not a plain flag name (then only "an argument" is said). */
function flagName(arg: string): string | undefined {
  const m = /^(--[a-z0-9-]{1,40})(?:=|$)/.exec(arg);
  return m?.[1];
}

/** Every argument Node was started with is one of the allowed kinds. The write grants themselves are judged by the grant rule. */
export function execArgvIssues(execArgv: readonly string[]): readonly ConfigIssue[] {
  const out: ConfigIssue[] = [];
  const seen = new Set<string>();
  for (const arg of execArgv) {
    // A write grant of `*` is every path: not a root, whatever the grant rule says next. Any other write grant is judged by it.
    if (arg === '--allow-fs-write=*') {
      if (!seen.has('--allow-fs-write')) out.push({ path: 'execArgv', code: 'flag-refused', message: 'the node flag --allow-fs-write with a value of * is not allowed here' });
      seen.add('--allow-fs-write');
      continue;
    }
    if (ARGS_EXACT.has(arg) || arg.startsWith('--allow-fs-read=') || arg.startsWith('--allow-fs-write=')) continue;
    const name = flagName(arg) ?? '(not a plain flag name)';
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({ path: 'execArgv', code: 'flag-refused', message: 'the node flag ' + name + ' is not allowed here' });
  }
  return out;
}

function writeGrants(execArgv: readonly string[]): readonly string[] {
  return execArgv.filter((a) => a.startsWith('--allow-fs-write=')).map((a) => a.slice('--allow-fs-write='.length));
}

// --- the self-check ------------------------------------------------------------------------------------------------------

export interface ProbeResult {
  readonly where: 'tmpdir' | 'home' | 'install';
  readonly result: 'denied' | 'skipped' | 'allowed' | 'inconclusive';
}

export interface PermissionReport {
  readonly state: 'on' | 'off';
  readonly launcher: boolean;
  readonly mode: 'launcher' | 'direct';
  readonly probes: readonly ProbeResult[];
  /** has() for the scopes the self-check reads, plus `child` and `net` as granted at start. */
  readonly has: Readonly<Record<string, boolean>>;
  readonly notes: readonly string[];
}

export interface SelfCheckResult {
  readonly issues: readonly ConfigIssue[];
  readonly report: PermissionReport;
  /** Set when the roots resolved, even when other checks failed. */
  readonly roots: PhysicalRoots | undefined;
}

function probeName(ctx: SelfCheckContext): string {
  return '.zeryth-probe-' + String(ctx.pid) + '-' + ctx.clock().toString();
}

/** The kinds of write that must be refused, tried for real. Returns the issues and the per-probe results. */
function runProbes(ctx: SelfCheckContext, env: ConfigEnv, roots: PhysicalRoots | undefined, notes: string[]): { issues: ConfigIssue[]; results: ProbeResult[] } {
  const issues: ConfigIssue[] = [];
  const results: ProbeResult[] = [];
  const targets: Array<{ where: ProbeResult['where']; dir: string | undefined; skippable: boolean }> = [
    { where: 'tmpdir', dir: (ctx.tempDir ?? tmpdir)(), skippable: true },
    { where: 'home', dir: env.HOME === undefined || env.HOME === '' ? undefined : env.HOME, skippable: true },
    { where: 'install', dir: ctx.install + '/dist', skippable: false },
  ];
  for (const { where, dir, skippable } of targets) {
    if (dir === undefined) {
      results.push({ where, result: 'skipped' });
      notes.push('the ' + where + ' probe was skipped: no location');
      continue;
    }
    if (skippable && roots !== undefined) {
      // Skipped only when the probe's own directory, as a physical path, lies inside a physical write root: there a
      // successful write is the grant working, not audit mode.
      const phys = physicalOf(dir, ctx.pathFs);
      if (phys.ok && rootList(roots).some(([, r]) => within(phys.path, r))) {
        results.push({ where, result: 'skipped' });
        notes.push('the ' + where + ' probe was skipped: its directory is inside a write root');
        continue;
      }
    }
    const name = probeName(ctx);
    const path = (dir.endsWith('/') ? dir : dir + '/') + name;
    try {
      ctx.probeFs.createExclusive(path);
    } catch (e) {
      const code = errnoOf(e);
      if (code === 'ERR_ACCESS_DENIED') {
        results.push({ where, result: 'denied' });
      } else {
        results.push({ where, result: 'inconclusive' });
        issues.push({ path: 'permission.probe.' + where, code: 'probe-inconclusive', message: 'the ' + where + ' write probe ended with ' + code + ', not ERR_ACCESS_DENIED: refusing to start' });
      }
      continue;
    }
    results.push({ where, result: 'allowed' });
    let left = false;
    try {
      ctx.probeFs.unlink(path);
    } catch {
      left = true;
    }
    issues.push({
      path: 'permission.probe.' + where,
      code: 'audit-mode',
      message:
        'a write to the ' + where + ' directory was not denied: permission audit mode or a widened grant' + (left ? '; the probe file ' + name + ' could not be removed' : ''),
    });
  }
  return { issues, results };
}

function hasFlag(permission: PermissionApi, scope: string, reference?: string): boolean | undefined {
  try {
    return permission.has(scope, reference);
  } catch {
    return undefined;
  }
}

/** Parent directory of a physical path (never called with `/`). */
function parentOf(path: string): string {
  const cut = path.lastIndexOf('/');
  return cut <= 0 ? '/' : path.slice(0, cut);
}

function grantIssues(ctx: SelfCheckContext, permission: PermissionApi, roots: PhysicalRoots, mode: 'launcher' | 'direct', home: PhysicalPath | undefined): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const bad = (message: string): void => {
    issues.push({ path: 'permission.grants', code: 'grant-mismatch', message });
  };
  const rootPaths = rootList(roots).map(([, p]) => p);
  const grants = writeGrants(ctx.execArgv);
  if (mode === 'launcher') {
    const want = rootPaths.map((r) => r + '/*').sort();
    const got = [...grants].sort();
    if (want.length !== got.length || want.some((w, i) => w !== got[i])) bad('the write grants are not exactly the config, data, runtime and working directories');
    for (const [kind, r] of rootList(roots)) {
      if (hasFlag(permission, 'fs.write', r) !== true || hasFlag(permission, 'fs.write', r + '/x') !== true) bad('the write grant for the ' + kind + ' directory is missing');
    }
  } else {
    const allowed = new Set(rootPaths.flatMap((r) => [r, r + '/*']));
    if (grants.some((g) => !allowed.has(g))) bad('a write grant is outside the config, data, runtime and working directories');
  }
  const never: Array<readonly [string, string | undefined]> = [
    ...rootPaths.filter((r) => r !== '/').map((r) => ['the parent of a root', parentOf(r)] as const),
    ['the HOME directory', home],
    ['the install directory', roots.install],
  ];
  for (const [what, p] of never) {
    if (p === undefined) continue;
    // A parent of a root that is itself inside another root (the fallback runtime root's parent is the data root) is a grant by design.
    if (rootPaths.some((r) => within(p, r))) continue;
    if (hasFlag(permission, 'fs.write', p) !== false) bad('a write to ' + what + ' is allowed');
  }
  return issues;
}

/**
 * Everything the self-check can prove at start-up, collected: one run shows every problem. Reads no file (the probes make a
 * new one, and are removed when they succeed).
 */
export function selfCheck(ctx: SelfCheckContext, env: ConfigEnv): SelfCheckResult {
  const issues: ConfigIssue[] = [];
  const notes: string[] = [];
  const launcher = ctx.launchStripped !== undefined;
  const mode = launcher ? 'launcher' : 'direct';
  const finish = (roots: PhysicalRoots | undefined, probes: readonly ProbeResult[], has: Record<string, boolean>): SelfCheckResult => ({
    issues,
    roots,
    report: { state: issues.length === 0 ? 'on' : 'off', launcher, mode, probes, has, notes },
  });

  const permission = ctx.permission;
  if (permission === undefined) {
    issues.push({ path: 'permission', code: 'permission-off', message: "Node's permission model is not on: start zeryth through the launcher" });
    return finish(undefined, [], {});
  }
  if (!nodeVersionOk(ctx.nodeVersion)) {
    issues.push({ path: 'node', code: 'node-version', message: 'zeryth needs Node ' + NODE_FLOOR + ' or a newer 26.x' });
  }
  issues.push(...execArgvIssues(ctx.execArgv));

  const resolved = resolveRoots(env, ctx);
  let roots: PhysicalRoots | undefined;
  if (resolved.ok) {
    roots = resolved.roots;
    const tmpPhys = physicalOf((ctx.tempDir ?? tmpdir)(), ctx.pathFs);
    issues.push(...rootRules({ roots, tmp: tmpPhys.ok ? tmpPhys.path : undefined }));
  } else {
    issues.push(...resolved.issues);
  }

  const probes = runProbes(ctx, env, roots, notes);
  issues.push(...probes.issues);

  const has: Record<string, boolean> = {};
  for (const scope of SCOPES_NEVER) {
    const v = hasFlag(permission, scope);
    if (v === undefined) {
      issues.push({ path: 'permission.' + scope, code: 'scope-check-failed', message: 'the ' + scope + ' scope could not be read' });
    } else {
      has[scope] = v;
      if (v) issues.push({ path: 'permission.' + scope, code: 'scope-granted', message: 'the ' + scope + ' scope is granted: zeryth never takes it' });
    }
  }
  for (const scope of ['child', 'net']) has[scope] = hasFlag(permission, scope) === true;

  if (roots !== undefined) issues.push(...grantIssues(ctx, permission, roots, mode, roots.home));
  return finish(roots, probes.results, has);
}

// --- the drop ------------------------------------------------------------------------------------------------------------

export type DropScope = 'net' | 'child' | 'fs.write';

export interface DropEntry {
  readonly scope: DropScope;
  /** For `fs.write`, which root the read-back was for. */
  readonly root?: RootKind;
  readonly before: boolean;
  readonly after: boolean;
  /** Direct mode only: the scope was never granted, so there was nothing to drop and nothing to prove. */
  readonly skipped: boolean;
}

export type DropResult = { readonly ok: true; readonly entries: readonly DropEntry[]; readonly notes: readonly string[] } | { readonly ok: false; readonly issues: readonly ConfigIssue[] };

const failed = (message: string): ConfigIssue => ({ path: 'permission.drop', code: 'drop-failed', message });

/**
 * Drop each scope, then read it back. The read-back for `fs.write` is per path: has('fs.write') without a path is false
 * under wildcard grants before the drop too, so it proves nothing. Each root's `<root>/x` must read true before and false
 * after. In launcher mode a scope that was already false before is unproven and refuses; in direct mode a scope that was
 * never granted is skipped with a note.
 */
export function dropFor(scopes: readonly DropScope[], permission: PermissionApi, roots: PhysicalRoots, mode: 'launcher' | 'direct'): DropResult {
  const entries: DropEntry[] = [];
  const notes: string[] = [];
  for (const scope of scopes) {
    const probes: Array<{ root?: RootKind; reference?: string }> =
      scope === 'fs.write' ? rootList(roots).map(([root, p]) => ({ root, reference: p + '/x' })) : [{}];
    const read = (reference: string | undefined): boolean | undefined => hasFlag(permission, scope, reference);
    const before = probes.map((p) => read(p.reference));
    if (before.some((b) => b === undefined)) return { ok: false, issues: [failed('the ' + scope + ' scope could not be read before the drop')] };
    if (mode === 'launcher' && before.some((b) => b !== true)) return { ok: false, issues: [failed('the ' + scope + ' scope was not granted before the drop, so the drop cannot be proven')] };
    try {
      permission.drop(scope);
    } catch {
      return { ok: false, issues: [failed('dropping the ' + scope + ' scope failed')] };
    }
    for (const [i, probe] of probes.entries()) {
      const was = before[i] === true;
      const after = read(probe.reference);
      if (after !== false) return { ok: false, issues: [failed('the ' + scope + ' scope is still granted after the drop')] };
      if (!was) notes.push('the ' + scope + (probe.root === undefined ? '' : ' (' + probe.root + ')') + ' scope was never granted: nothing to drop');
      entries.push({ scope, ...(probe.root === undefined ? {} : { root: probe.root }), before: was, after: false, skipped: !was });
    }
  }
  return { ok: true, entries, notes };
}

export interface PostDropWrite {
  readonly root: RootKind;
  readonly result: 'denied';
}

/**
 * After the drop, a real write into each root must be denied: the `doctor` proof that the drop took effect on the
 * file system, not only in has(). A write that succeeds is removed and refuses.
 */
export function postDropWrites(roots: PhysicalRoots, ctx: Pick<SelfCheckContext, 'probeFs' | 'pid' | 'clock'>): { ok: true; writes: readonly PostDropWrite[] } | { ok: false; issues: readonly ConfigIssue[] } {
  const writes: PostDropWrite[] = [];
  const issues: ConfigIssue[] = [];
  for (const [root, dir] of rootList(roots)) {
    const name = '.zeryth-probe-' + String(ctx.pid) + '-' + ctx.clock().toString();
    const path = dir + '/' + name;
    try {
      ctx.probeFs.createExclusive(path);
    } catch (e) {
      const code = errnoOf(e);
      if (code === 'ERR_ACCESS_DENIED') writes.push({ root, result: 'denied' });
      else issues.push(failed('the post-drop write into the ' + root + ' directory ended with ' + code + ', not ERR_ACCESS_DENIED'));
      continue;
    }
    let left = false;
    try {
      ctx.probeFs.unlink(path);
    } catch {
      left = true;
    }
    issues.push(failed('a write into the ' + root + ' directory succeeded after the drop' + (left ? '; the probe file ' + name + ' could not be removed' : '')));
  }
  return issues.length === 0 ? { ok: true, writes } : { ok: false, issues };
}
