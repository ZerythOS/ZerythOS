// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Startup checks, run before any command except the fixed-text ones (--version, --help) reads anything, in this order:
//   1. the environment: variables that would weaken the connection are refused (by name, whatever the value) or marked;
//      the names the launcher removed (ZERYTH_LAUNCH_STRIPPED) count as present, and a reserved-prefix name that is still
//      in the environment means the launcher did not run: refused;
//   2. the permission self-check (selfcheck.ts): real probes, scopes, grants, the Node floor, the roots and their rules;
//   3. the three roots (config, data, runtime): stat only, nothing is created, repaired or chmod'ed. Only when 1 and 2 are clean.
// Only after all pass does a command get a StartupOk, and a command handler can be called with nothing else (T-6).
// Output carries names from the tables below and fixed text: never an environment value, never an arbitrary name.
// Pure except the node* file system objects.
import { closeSync, constants, openSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import type { ConfigEnv, ConfigIssue, PhysicalFs, PhysicalPath, RuntimeSource } from '../config/index.ts';
import { type PermissionReport, type PhysicalRoots, type ProbeFs, type SelfCheckContext, errnoOf, selfCheck } from './selfcheck.ts';

/** A red marker: something in effect that the user should know about. Messages are fixed text. */
export interface Marker {
  readonly id: string;
  readonly level: 'red';
  readonly message: string;
}

// --- environment ---------------------------------------------------------------------------------------------------

/** Refused on presence, any value (D17): an unset-it rule has no value to parse, and parsing is where bypasses live. */
const ENV_REFUSED = ['NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_USE_ENV_PROXY'] as const;
/** Exact names. Set, and ignored by zeryth's own connections. */
const ENV_IGNORED = ['NODE_EXTRA_CA_CERTS', 'NODE_USE_SYSTEM_CA', 'SSL_CERT_FILE', 'SSL_CERT_DIR'] as const;
/** Any case (compared upper-cased); the marker always carries the upper-case name. */
const ENV_PROXY = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'] as const;

/**
 * The fixed table of names the launcher removes (the exact list; every other name it removes is one of the reserved
 * prefixes below). Only these are ever shown by name; any other stripped name is counted.
 */
export const ENV_STRIPPED_TABLE = [
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_PRESERVE_SYMLINKS',
  'NODE_REPL_EXTERNAL_MODULE',
  'NODE_DEBUG',
  'NODE_DEBUG_NATIVE',
  'NODE_NO_WARNINGS',
  'NODE_REDIRECT_WARNINGS',
  'NODE_V8_COVERAGE',
  'NODE_COMPILE_CACHE',
  'NODE_PENDING_DEPRECATION',
  'NODE_ICU_DATA',
  'NODE_EXTRA_CA_CERTS',
  'NODE_USE_SYSTEM_CA',
  'NODE_USE_ENV_PROXY',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'NODE_SKIP_PLATFORM_CHECK',
  'OPENSSL_CONF',
  'OPENSSL_MODULES',
  'OPENSSL_ENGINES',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'PI_TUI_WRITE_LOG',
  'PI_TUI_DEBUG',
  'PI_TUI_DEBUG_REDRAW',
  'PI_TUI_ESC_TIMEOUT',
  'PI_PROGRAM_STATUS',
] as const;

/** A name that starts with one of these is removed by the launcher, and refused here when it is still present. */
export const RESERVED_PREFIXES = ['NODE_', 'OPENSSL_', 'SSL_CERT_', 'PI_TUI_'] as const;

export interface EnvCheck {
  readonly issues: readonly ConfigIssue[];
  readonly markers: readonly Marker[];
}

const IN_TABLE: ReadonlySet<string> = new Set(ENV_STRIPPED_TABLE);
const MAX_STRIPPED = 256;
const NAME_SHAPE = /^[A-Za-z0-9_]{1,128}$/;

export interface Launch {
  /** True when ZERYTH_LAUNCH_STRIPPED was present (even empty): the launcher started this process. */
  readonly launcher: boolean;
  /** Well-formed names from the list, at most 256 entries looked at, each once. */
  readonly names: readonly string[];
  /** Entries that were malformed or past the 256th: counted, never shown. */
  readonly uncounted: number;
}

/** Parse ZERYTH_LAUNCH_STRIPPED (names only, comma separated). Anything else in it is dropped and counted, never echoed. */
export function parseLaunch(raw: string | undefined): Launch {
  if (raw === undefined) return { launcher: false, names: [], uncounted: 0 };
  if (raw === '') return { launcher: true, names: [], uncounted: 0 };
  const entries = raw.split(',');
  const names: string[] = [];
  let uncounted = Math.max(0, entries.length - MAX_STRIPPED);
  for (const entry of entries.slice(0, MAX_STRIPPED)) {
    if (!NAME_SHAPE.test(entry)) uncounted += 1;
    else if (!names.includes(entry)) names.push(entry);
  }
  return { launcher: true, names, uncounted };
}

/**
 * The env table applied to the names present and, in launcher mode, the names the launcher removed. Deterministic order:
 * the table's. A removed name is marked "removed by the launcher"; a table name removed and not otherwise handled gets an
 * `env-stripped` marker; every other removed name is only counted.
 */
export function checkEnv(presentNames: readonly string[], launch: Launch = { launcher: false, names: [], uncounted: 0 }): EnvCheck {
  const stripped = new Set(launch.names);
  const exact = new Set([...presentNames, ...launch.names]);
  const upper = new Set(presentNames.map((n) => n.toUpperCase()));
  const issues: ConfigIssue[] = [];
  const markers: Marker[] = [];
  for (const name of ENV_REFUSED) {
    if (exact.has(name)) issues.push({ path: 'env.' + name, code: 'env-refused', message: name + ' is set: unset it, whatever its value' });
  }
  for (const name of ENV_IGNORED) {
    if (exact.has(name)) {
      markers.push({ id: 'env-ignored', level: 'red', message: name + ' is set and ignored by zeryth' + (stripped.has(name) ? ' (removed by the launcher)' : '') });
    }
  }
  for (const name of ENV_PROXY) {
    if (upper.has(name)) {
      markers.push({ id: 'env-ignored', level: 'red', message: name + " is set; ignored by zeryth's own connections, only net.proxy is used" });
    }
  }
  const handled = new Set<string>([...ENV_REFUSED, ...ENV_IGNORED]);
  for (const name of ENV_STRIPPED_TABLE) {
    if (stripped.has(name) && !handled.has(name)) {
      markers.push({ id: 'env-stripped', level: 'red', message: name + ' was set; the launcher removed it, it has no effect on this run' });
    }
  }
  const others = launch.names.filter((n) => !IN_TABLE.has(n)).length + launch.uncounted;
  if (others > 0) {
    markers.push({ id: 'env-stripped', level: 'red', message: String(others) + ' other environment variable(s) with a reserved prefix were set; the launcher removed them, they have no effect on this run' });
  }
  return { issues, markers };
}

/**
 * A name with a reserved prefix that is still in the environment means the launcher did not run, or did not remove it.
 * The two names that are refused on presence anyway are left to that rule. Only table names are shown; others are counted.
 */
export function checkLeftover(presentNames: readonly string[]): readonly ConfigIssue[] {
  const left = presentNames.filter((n) => RESERVED_PREFIXES.some((p) => n.startsWith(p)) && !(ENV_REFUSED as readonly string[]).includes(n));
  if (left.length === 0) return [];
  const shown = ENV_STRIPPED_TABLE.filter((n) => left.includes(n));
  const others = left.filter((n) => !IN_TABLE.has(n)).length;
  const text = [shown.join(', '), others > 0 ? String(others) + ' other variable(s) with a reserved prefix' : ''].filter((t) => t !== '').join(' and ');
  return [
    {
      path: 'env',
      code: 'launcher-bypassed',
      message: text + (shown.length + others > 1 || others > 0 ? ' are' : ' is') + ' still set: the launcher did not run or did not remove them; start zeryth through the launcher',
    },
  ];
}

// --- roots ---------------------------------------------------------------------------------------------------------

export type RootStat =
  | { readonly kind: 'ok'; readonly isDirectory: boolean; readonly uid: number; readonly mode: number }
  | { readonly kind: 'missing' }
  | { readonly kind: 'error'; readonly code: string };

/** Read-only file system access for the root checks, injectable so tests reach branches the binary cannot (a foreign owner). */
export interface RootFs {
  /** stat, following symlinks. ENOENT and ENOTDIR are `missing`; every other failure (EACCES, ELOOP, ERR_ACCESS_DENIED) is `error`. */
  stat(path: string): RootStat;
}

export const nodeRootFs: RootFs = {
  stat(path) {
    try {
      const st = statSync(path);
      return { kind: 'ok', isDirectory: st.isDirectory(), uid: st.uid, mode: st.mode };
    } catch (e) {
      const code = errnoOf(e);
      if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing' };
      return { kind: 'error', code };
    }
  },
};

/** The node file system behind the self-check: a path lookup that follows symlinks, and the two probe calls. */
export const nodePhysicalFs: PhysicalFs = {
  isDirectory(path) {
    try {
      return statSync(path).isDirectory();
    } catch (e) {
      const code = errnoOf(e);
      if (code === 'ENOENT' || code === 'ENOTDIR') return false;
      throw e;
    }
  },
  // The native call checks the one path it is given; the JS one would look at every ancestor, which a narrow read grant denies.
  realpath: (path) => realpathSync.native(path),
};

export const nodeProbeFs: ProbeFs = {
  createExclusive(path) {
    closeSync(openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600));
  },
  unlink: (path) => {
    unlinkSync(path);
  },
};

export type RootName = 'config' | 'data' | 'runtime';

function octal(mode: number): string {
  return '0' + (mode & 0o7777).toString(8).padStart(3, '0');
}

interface RootVerdict {
  readonly issue?: ConfigIssue;
  readonly marker?: Marker;
}

/** The root rule: a directory, owned by the current user, not writable by group or others; readable by them is a marker. */
function judgeRoot(which: RootName, path: PhysicalPath, fs: RootFs, uid: number): RootVerdict {
  const at = 'roots.' + which;
  const st = fs.stat(path);
  if (st.kind === 'missing') return {};
  if (st.kind === 'error') {
    return { issue: { path: at, code: 'root-unreadable', message: which + ' root cannot be inspected (' + st.code + '): refusing to start' } };
  }
  if (!st.isDirectory) return { issue: { path: at, code: 'root-not-dir', message: which + ' root is not a directory' } };
  if (st.uid !== uid) return { issue: { path: at, code: 'root-owner', message: which + ' root is not owned by the current user' } };
  if ((st.mode & 0o022) !== 0) {
    return {
      issue: { path: at, code: 'root-writable', message: which + ' root is writable by group or others (mode ' + octal(st.mode) + '): it must not be' },
    };
  }
  if ((st.mode & 0o044) !== 0) {
    return { marker: { id: 'root-readable', level: 'red', message: which + ' root is readable by group or others (mode ' + octal(st.mode) + '); 0700 is expected' } };
  }
  return {};
}

const FIX_XDG = 'fix or unset XDG_RUNTIME_DIR';

/** XDG_RUNTIME_DIR itself must be a directory owned by the user with no group or world bit at all (the XDG rule: 0700). */
function judgeRuntimeBase(base: PhysicalPath, fs: RootFs, uid: number): ConfigIssue | undefined {
  const at = 'roots.runtime';
  const unsafe = (why: string): ConfigIssue => ({ path: at, code: 'runtime-unsafe', message: 'XDG_RUNTIME_DIR ' + why + ': ' + FIX_XDG });
  const st = fs.stat(base);
  if (st.kind === 'missing') return unsafe('does not exist');
  if (st.kind === 'error') {
    return { path: at, code: 'root-unreadable', message: 'XDG_RUNTIME_DIR cannot be inspected (' + st.code + '): refusing to start' };
  }
  if (!st.isDirectory) return unsafe('is not a directory');
  if (st.uid !== uid) return unsafe('is not owned by the current user');
  if ((st.mode & 0o077) !== 0) return unsafe('is accessible by group or others (mode ' + octal(st.mode) + ')');
  return undefined;
}

export type RootsResult =
  | {
      readonly ok: true;
      readonly runtimeSource: RuntimeSource;
      readonly markers: readonly Marker[];
    }
  | { readonly ok: false; readonly issues: readonly ConfigIssue[] };

/**
 * Inspect the config, data and runtime roots, already resolved to physical paths. Stat only: nothing is created or
 * changed. A root that does not exist is fine. A set XDG_RUNTIME_DIR that is unsafe is refused, never replaced by the
 * fallback (D6).
 */
export function inspectRoots(roots: PhysicalRoots, fs: RootFs, uid: number): RootsResult {
  const issues: ConfigIssue[] = [];
  const markers: Marker[] = [];
  const take = (v: RootVerdict): void => {
    if (v.issue !== undefined) issues.push(v.issue);
    if (v.marker !== undefined) markers.push(v.marker);
  };

  take(judgeRoot('config', roots.config, fs, uid));
  take(judgeRoot('data', roots.data, fs, uid));
  if (roots.runtimeBase !== undefined) {
    const bad = judgeRuntimeBase(roots.runtimeBase, fs, uid);
    if (bad !== undefined) issues.push(bad);
    else take(judgeRoot('runtime', roots.runtime, fs, uid));
  } else {
    take(judgeRoot('runtime', roots.runtime, fs, uid));
    markers.push({ id: 'runtime-fallback', level: 'red', message: 'XDG_RUNTIME_DIR is not set: the runtime directory is the run directory inside the data root' });
  }

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, runtimeSource: roots.runtimeSource, markers };
}

export interface StartupInput {
  readonly env: ConfigEnv;
  /** Names of the variables present in the process environment. Names only, never values. */
  readonly presentNames: readonly string[];
  readonly fs: RootFs;
  readonly uid: number;
  readonly selfcheck: SelfCheckContext;
}

export type StartupResult = { readonly ok: true; readonly value: StartupOk } | { readonly ok: false; readonly issues: readonly ConfigIssue[] };

/**
 * Proof that the startup checks passed. The constructor is private and the only way to get one is StartupOk.check(),
 * which runs the checks, so it cannot be made up. Every command handler takes one: a new command cannot skip the
 * checks, the type does not let it (T-6).
 */
export class StartupOk {
  readonly #checked = true;

  private constructor(
    /** The four roots and the install directory, each one physical path: what is granted, written and shown. */
    readonly roots: PhysicalRoots,
    /** Env markers, then root markers, in a fixed order. */
    readonly markers: readonly Marker[],
    readonly permission: PermissionReport,
    readonly launch: Launch,
  ) {}

  get checked(): boolean {
    return this.#checked;
  }

  get configRoot(): PhysicalPath {
    return this.roots.config;
  }

  get dataRoot(): PhysicalPath {
    return this.roots.data;
  }

  get runtimeRoot(): PhysicalPath {
    return this.roots.runtime;
  }

  get runtimeSource(): RuntimeSource {
    return this.roots.runtimeSource;
  }

  /**
   * Order: the environment, then the permission self-check (their issues are collected together, so one run shows every
   * refusal); a refusal stops here and nothing else is looked at. Then the roots, stat only. Never opens the config file.
   */
  static check(input: StartupInput): StartupResult {
    const launch = parseLaunch(input.selfcheck.launchStripped);
    const env = checkEnv(input.presentNames, launch);
    const self = selfCheck(input.selfcheck, input.env);
    const issues = [...env.issues, ...checkLeftover(input.presentNames), ...self.issues];
    if (issues.length > 0) return { ok: false, issues };
    if (self.roots === undefined) return { ok: false, issues: [{ path: 'roots', code: 'root-invalid', message: 'the roots could not be resolved' }] };
    const inspected = inspectRoots(self.roots, input.fs, input.uid);
    if (!inspected.ok) return { ok: false, issues: inspected.issues };
    return { ok: true, value: new StartupOk(self.roots, [...env.markers, ...inspected.markers], self.report, launch) };
  }
}
