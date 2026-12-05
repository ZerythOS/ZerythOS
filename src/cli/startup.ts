// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Startup checks (P1-01), run before any command except the fixed-text ones (--version, --help) reads anything:
//   1. the environment: variables that would weaken the connection are refused (by name, whatever the value) or marked;
//   2. the three roots (config, data, runtime): stat only, nothing is created, repaired or chmod'ed.
// Only after both pass does a command get a StartupOk, and a command handler can be called with nothing else (T-6).
// Output carries names from the table below and fixed text: never an environment value, never an arbitrary name.
// Pure except nodeRootFs. The environment's names come in as a list, so a launcher can later pass the names it removed.
import { statSync } from 'node:fs';
import { type ConfigEnv, type ConfigIssue, type RuntimeSource, resolveConfigRoot, resolveDataRoot, resolveRuntimeRoot } from '../config/index.ts';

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

export interface EnvCheck {
  readonly issues: readonly ConfigIssue[];
  readonly markers: readonly Marker[];
}

/** The env table applied to a list of variable names. Deterministic order: the table's. */
export function checkEnv(presentNames: readonly string[]): EnvCheck {
  const exact = new Set(presentNames);
  const upper = new Set(presentNames.map((n) => n.toUpperCase()));
  const issues: ConfigIssue[] = [];
  const markers: Marker[] = [];
  for (const name of ENV_REFUSED) {
    if (exact.has(name)) issues.push({ path: 'env.' + name, code: 'env-refused', message: name + ' is set: unset it, whatever its value' });
  }
  for (const name of ENV_IGNORED) {
    if (exact.has(name)) markers.push({ id: 'env-ignored', level: 'red', message: name + ' is set and ignored by zeryth' });
  }
  for (const name of ENV_PROXY) {
    if (upper.has(name)) {
      markers.push({ id: 'env-ignored', level: 'red', message: name + " is set; ignored by zeryth's own connections, only net.proxy is used" });
    }
  }
  return { issues, markers };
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

function errnoOf(e: unknown): string {
  if (typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(e.code)) return e.code;
  return 'UNKNOWN';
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

export type RootName = 'config' | 'data' | 'runtime';

function octal(mode: number): string {
  return '0' + (mode & 0o7777).toString(8).padStart(3, '0');
}

interface RootVerdict {
  readonly issue?: ConfigIssue;
  readonly marker?: Marker;
}

/** The root rule: a directory, owned by the current user, not writable by group or others; readable by them is a marker. */
function judgeRoot(which: RootName, path: string, fs: RootFs, uid: number): RootVerdict {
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
function judgeRuntimeBase(base: string, fs: RootFs, uid: number): ConfigIssue | undefined {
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
      readonly dataRoot: string;
      readonly runtimeRoot: string;
      readonly runtimeSource: RuntimeSource;
      readonly markers: readonly Marker[];
    }
  | { readonly ok: false; readonly issues: readonly ConfigIssue[] };

/**
 * Resolve and inspect the config, data and runtime roots. Stat only: nothing is created or changed. A root that does
 * not exist is fine. A set XDG_RUNTIME_DIR that is unsafe is refused, never replaced by the fallback (D6). The one
 * config-root resolution failure keeps the loader's own `root` code so the output is the same whoever reports it.
 */
export function inspectRoots(env: ConfigEnv, fs: RootFs, uid: number): RootsResult {
  const issues: ConfigIssue[] = [];
  const markers: Marker[] = [];
  const take = (v: RootVerdict): void => {
    if (v.issue !== undefined) issues.push(v.issue);
    if (v.marker !== undefined) markers.push(v.marker);
  };

  const config = resolveConfigRoot(env);
  if (config.ok) take(judgeRoot('config', config.root, fs, uid));
  else issues.push({ path: '', code: 'root', message: config.error });

  const data = resolveDataRoot(env);
  if (data.ok) take(judgeRoot('data', data.root, fs, uid));
  else issues.push({ path: 'roots.data', code: 'root-invalid', message: data.error });

  const runtime = resolveRuntimeRoot(env);
  let runtimeRoot = '';
  let runtimeSource: RuntimeSource = 'data-run';
  if (runtime.ok) {
    runtimeRoot = runtime.root;
    runtimeSource = runtime.source;
    if (runtime.base !== undefined) {
      const bad = judgeRuntimeBase(runtime.base, fs, uid);
      if (bad !== undefined) issues.push(bad);
      else take(judgeRoot('runtime', runtime.root, fs, uid));
    } else {
      take(judgeRoot('runtime', runtime.root, fs, uid));
      markers.push({ id: 'runtime-fallback', level: 'red', message: 'XDG_RUNTIME_DIR is not set: the runtime directory is the run directory inside the data root' });
    }
  } else if (runtime.variable !== undefined) {
    issues.push({ path: 'roots.runtime', code: 'root-invalid', message: runtime.error });
  }
  // With no resolvable data root and no XDG_RUNTIME_DIR the runtime root has no base either: roots.data already says why.

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, dataRoot: data.ok ? data.root : '', runtimeRoot, runtimeSource, markers };
}

export interface StartupInput {
  readonly env: ConfigEnv;
  /** Names of the variables present in the process environment. Names only, never values. */
  readonly presentNames: readonly string[];
  readonly fs: RootFs;
  readonly uid: number;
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
    readonly dataRoot: string,
    readonly runtimeRoot: string,
    readonly runtimeSource: RuntimeSource,
    /** Env markers, then root markers, in a fixed order. */
    readonly markers: readonly Marker[],
  ) {}

  get checked(): boolean {
    return this.#checked;
  }

  /** Order: environment first (a refusal stops here, nothing else is looked at), then the roots. Never opens the config file. */
  static check(input: StartupInput): StartupResult {
    const env = checkEnv(input.presentNames);
    if (env.issues.length > 0) return { ok: false, issues: env.issues };
    const roots = inspectRoots(input.env, input.fs, input.uid);
    if (!roots.ok) return { ok: false, issues: roots.issues };
    return { ok: true, value: new StartupOk(roots.dataRoot, roots.runtimeRoot, roots.runtimeSource, [...env.markers, ...roots.markers]) };
  }
}
