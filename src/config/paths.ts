// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// The three roots zeryth uses, each resolved from the environment only, never from the cwd, a project directory or a repo:
//   config  $XDG_CONFIG_HOME/zeryth, or ~/.config/zeryth when XDG_CONFIG_HOME is unset or empty (A-13);
//   data    $XDG_DATA_HOME/zeryth, or ~/.local/share/zeryth;
//   runtime $XDG_RUNTIME_DIR/zeryth when XDG_RUNTIME_DIR is set, else <data root>/run (D15). Never a shared temp dir.
// A relative or NUL-carrying variable is an error, not a guess. The resolvers are pure: nothing here touches the file
// system. A path becomes a PhysicalPath (the form every grant, every write and every display uses) only through
// physicalOf(), which asks an injected PhysicalFs and is the one place a PhysicalPath is made.
import { isAbsolute, join } from 'node:path';

/** The only environment variables this module looks at. Pass process.env or a test object. */
export interface ConfigEnv {
  readonly HOME?: string | undefined;
  readonly XDG_CONFIG_HOME?: string | undefined;
  readonly XDG_DATA_HOME?: string | undefined;
  readonly XDG_RUNTIME_DIR?: string | undefined;
}

export type ConfigRoot = { readonly ok: true; readonly root: string } | { readonly ok: false; readonly error: string };

/** Where the runtime root came from: `xdg` (XDG_RUNTIME_DIR/zeryth) or `data-run` (the fallback <data root>/run). */
export type RuntimeSource = 'xdg' | 'data-run';

export type RuntimeRoot =
  | {
      readonly ok: true;
      readonly root: string;
      readonly source: RuntimeSource;
      /** The XDG_RUNTIME_DIR directory itself (source `xdg` only): it is checked against 0o077, the root inside it against the root rule. */
      readonly base: string | undefined;
    }
  | { readonly ok: false; readonly error: string; readonly variable: 'XDG_RUNTIME_DIR' | undefined };

export const CONFIG_DIR_NAME = 'zeryth';
export const CONFIG_FILE_NAME = 'config.yaml';
/** The runtime directory inside the data root, used when XDG_RUNTIME_DIR is unset. */
export const RUNTIME_FALLBACK_NAME = 'run';

function usable(value: string | undefined): value is string {
  return value !== undefined && value !== '';
}

function absoluteProblem(value: string): boolean {
  return !isAbsolute(value) || value.includes('\0');
}

export function resolveConfigRoot(env: ConfigEnv): ConfigRoot {
  const xdg = env.XDG_CONFIG_HOME;
  if (usable(xdg)) {
    // A relative path would make the root depend on the cwd. Refuse instead of guessing.
    if (absoluteProblem(xdg)) return { ok: false, error: 'XDG_CONFIG_HOME must be an absolute path' };
    return { ok: true, root: join(xdg, CONFIG_DIR_NAME) };
  }
  const home = env.HOME;
  if (!usable(home)) return { ok: false, error: 'neither XDG_CONFIG_HOME nor HOME is set' };
  if (absoluteProblem(home)) return { ok: false, error: 'HOME must be an absolute path' };
  return { ok: true, root: join(home, '.config', CONFIG_DIR_NAME) };
}

export function resolveDataRoot(env: ConfigEnv): ConfigRoot {
  const xdg = env.XDG_DATA_HOME;
  if (usable(xdg)) {
    if (absoluteProblem(xdg)) return { ok: false, error: 'XDG_DATA_HOME must be an absolute path' };
    return { ok: true, root: join(xdg, CONFIG_DIR_NAME) };
  }
  const home = env.HOME;
  if (!usable(home)) return { ok: false, error: 'neither XDG_DATA_HOME nor HOME is set' };
  if (absoluteProblem(home)) return { ok: false, error: 'HOME must be an absolute path' };
  return { ok: true, root: join(home, '.local', 'share', CONFIG_DIR_NAME) };
}

export function resolveRuntimeRoot(env: ConfigEnv): RuntimeRoot {
  const xdg = env.XDG_RUNTIME_DIR;
  if (usable(xdg)) {
    if (absoluteProblem(xdg)) return { ok: false, error: 'XDG_RUNTIME_DIR must be an absolute path', variable: 'XDG_RUNTIME_DIR' };
    return { ok: true, root: join(xdg, CONFIG_DIR_NAME), source: 'xdg', base: xdg };
  }
  const data = resolveDataRoot(env);
  if (!data.ok) return { ok: false, error: data.error, variable: undefined };
  return { ok: true, root: join(data.root, RUNTIME_FALLBACK_NAME), source: 'data-run', base: undefined };
}

// --- physical paths --------------------------------------------------------------------------------------------------

declare const physicalBrand: unique symbol;

/**
 * An absolute path with no symlink in any component that exists, and no empty, `.` or `..` part. Node's write grants are
 * lexical, so the path that is granted is the path that must be written through. A function that takes a root takes
 * this type: a plain string does not type-check there.
 */
export type PhysicalPath = string & { readonly [physicalBrand]: true };

/** What physicalOf() needs from the file system. Both calls may throw an error with a `code`. */
export interface PhysicalFs {
  /** true for a directory (following symlinks), false when nothing is there (ENOENT, ENOTDIR). Any other failure throws. */
  isDirectory(path: string): boolean;
  /** The canonical path of an existing directory. */
  realpath(path: string): string;
}

export type PathProblem = 'not-absolute' | 'plain-names' | 'characters';

/**
 * Why a path value cannot be a root, or undefined. Not absolute; an empty, `.` or `..` part (a trailing slash is an
 * empty part); or a character that widens or splits a grant: `*`, `,`, a newline (and NUL, which no path can hold).
 * The launcher applies the same rules in sh.
 */
export function pathProblem(path: string): PathProblem | undefined {
  if (!path.startsWith('/')) return 'not-absolute';
  // The root directory itself is a path of plain names (it has none): the workspace rules, not this one, refuse it.
  if (path === '/') return undefined;
  if (path.includes('*') || path.includes(',') || path.includes('\n') || path.includes('\0')) return 'characters';
  if (path.slice(1).split('/').some((part) => part === '' || part === '.' || part === '..')) return 'plain-names';
  return undefined;
}

/**
 * The only way a string becomes a PhysicalPath: through physicalOf() below, which calls this on a path it built from a
 * canonical directory. Private, so a string cannot be taken for a physical path anywhere else.
 */
function isPhysical(path: string): path is PhysicalPath {
  return pathProblem(path) === undefined;
}

export type PhysicalResult =
  | { readonly ok: true; readonly path: PhysicalPath }
  | { readonly ok: false; readonly problem: PathProblem }
  /** `code` is the error code of the failed look-up (EACCES, ELOOP, ERR_ACCESS_DENIED, ...), or UNKNOWN. */
  | { readonly ok: false; readonly problem: 'unresolvable'; readonly code: string };

function codeOf(e: unknown): string {
  if (typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(e.code)) return e.code;
  return 'UNKNOWN';
}

/**
 * The physical form of `path`: the deepest existing ancestor made canonical, the names that do not exist yet appended
 * unchanged (the launcher's rule). The input and the result are both checked with pathProblem(). A directory that exists
 * but cannot be resolved is `unresolvable`, never guessed.
 */
export function physicalOf(path: string, fs: PhysicalFs): PhysicalResult {
  const first = pathProblem(path);
  if (first !== undefined) return { ok: false, problem: first };
  let rest = '';
  let current = path;
  for (;;) {
    let isDir: boolean;
    try {
      isDir = fs.isDirectory(current);
    } catch (e) {
      return { ok: false, problem: 'unresolvable', code: codeOf(e) };
    }
    if (isDir) {
      let real: string;
      try {
        real = fs.realpath(current);
      } catch (e) {
        return { ok: false, problem: 'unresolvable', code: codeOf(e) };
      }
      const joined = (real === '/' ? '' : real) + rest || '/';
      if (isPhysical(joined)) return { ok: true, path: joined };
      return { ok: false, problem: pathProblem(joined) ?? 'plain-names' };
    }
    const cut = current.lastIndexOf('/');
    rest = current.slice(cut) + rest;
    current = cut === 0 ? '/' : current.slice(0, cut);
  }
}

/** `a` is `b` or lies inside it (both physical, so a plain prefix test on whole names is enough). */
export function within(a: string, b: string): boolean {
  return a === b || a.startsWith(b === '/' ? '/' : b + '/');
}
