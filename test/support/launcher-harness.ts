// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// The stub installation around the real bin/zeryth (P1-02): the launcher is copied unchanged into <dir>/inst/bin and
// <dir>/inst/dist/zeryth.mjs is test/fixtures/permission/stub-dist.mjs, which reports what it was given or runs the
// program named by ZTEST_PROGRAM. So the real flags and the real environment scrub are exercised without waiting for a
// command that blocks, and one test can say exactly what reached Node.
//
// A "world" is one private directory (0700, physical path) holding a HOME, the three XDG directories, a temp directory,
// a working directory and the stub installation; the roots inside them are NOT created.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const LAUNCHER = join(ROOT, 'bin', 'zeryth');
export const FIXTURES = join(ROOT, 'test', 'fixtures', 'permission');

export interface Shell {
  readonly name: string;
  /** The command and its arguments before the launcher path. */
  readonly argv: readonly string[];
}

/** The absolute path of `cmd` as the test process's PATH finds it, or undefined. A launcher run may have another PATH. */
export function which(cmd: string): string | undefined {
  const r = spawnSync('sh', ['-c', 'command -v "$1"', 'sh', cmd], { encoding: 'utf8' });
  const path = r.stdout.trim();
  return r.status === 0 && path.startsWith('/') ? path : undefined;
}

/** dash and `bash --posix` where they exist (as absolute paths); where there is no dash (macOS) the system sh instead. */
export function availableShells(): readonly Shell[] {
  const shells: Shell[] = [];
  const dash = which('dash');
  const sh = which('sh');
  const bash = which('bash');
  if (dash !== undefined) shells.push({ name: 'dash', argv: [dash] });
  else if (sh !== undefined) shells.push({ name: 'sh', argv: [sh] });
  if (bash !== undefined) shells.push({ name: 'bash --posix', argv: [bash, '--posix'] });
  return shells;
}

let counter = 0;

export interface World {
  readonly dir: string;
  readonly home: string;
  readonly xdgConfig: string;
  readonly xdgData: string;
  readonly xdgRuntime: string;
  readonly tmp: string;
  readonly cwd: string;
  /** The stub installation: <dir>/inst. */
  readonly install: string;
  readonly launcher: string;
  /** The roots as the launcher resolves them when the XDG variables of env() are set (none of them exists yet). */
  readonly configRoot: string;
  readonly dataRoot: string;
  readonly runtimeRoot: string;
  /** The launcher's environment: PATH, HOME, the three XDG directories, TMPDIR, LANG; then `extra`. A value of undefined removes the name. */
  env(extra?: Readonly<Record<string, string | undefined>>): NodeJS.ProcessEnv;
}

/** `base` must exist. `label` may contain a space or other awkward characters: it becomes part of the path. */
export function makeWorld(base: string, label: string): World {
  counter += 1;
  const dir = join(realpathSync(base), String(counter) + '-' + label);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const sub = (name: string): string => {
    const p = join(dir, name);
    mkdirSync(p, { mode: 0o700 });
    chmodSync(p, 0o700);
    return p;
  };
  const home = sub('home');
  const xdgConfig = sub('config');
  const xdgData = sub('data');
  const xdgRuntime = sub('runtime');
  const tmp = sub('tmp');
  const cwd = sub('cwd');
  const install = join(dir, 'inst');
  mkdirSync(join(install, 'bin'), { recursive: true });
  mkdirSync(join(install, 'dist'));
  const launcher = join(install, 'bin', 'zeryth');
  copyFileSync(LAUNCHER, launcher);
  chmodSync(launcher, 0o755);
  copyFileSync(join(FIXTURES, 'stub-dist.ts'), join(install, 'dist', 'zeryth.mjs'));
  return {
    dir,
    home,
    xdgConfig,
    xdgData,
    xdgRuntime,
    tmp,
    cwd,
    install,
    launcher,
    configRoot: join(xdgConfig, 'zeryth'),
    dataRoot: join(xdgData, 'zeryth'),
    runtimeRoot: join(xdgRuntime, 'zeryth'),
    env(extra = {}) {
      const env: NodeJS.ProcessEnv = {
        PATH: process.env['PATH'] ?? '',
        HOME: home,
        XDG_CONFIG_HOME: xdgConfig,
        XDG_DATA_HOME: xdgData,
        XDG_RUNTIME_DIR: xdgRuntime,
        TMPDIR: tmp,
        LANG: 'C',
      };
      for (const [name, value] of Object.entries(extra)) {
        if (value === undefined) delete env[name];
        else env[name] = value;
      }
      return env;
    },
  };
}

export interface LaunchResult {
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface LaunchOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly input?: string;
  /** The path to run instead of the world's launcher (a symlink to it, say). */
  readonly path?: string;
  readonly timeoutMs?: number;
}

/** Run the launcher under `shell`, synchronously. The default cwd is the world's cwd and the default env is world.env(). */
export function launch(w: World, shell: Shell, args: readonly string[], opts: LaunchOptions = {}): LaunchResult {
  const [cmd, ...pre] = shell.argv;
  if (cmd === undefined) throw new Error('empty shell');
  const r = spawnSync(cmd, [...pre, opts.path ?? w.launcher, ...args], {
    cwd: opts.cwd ?? w.cwd,
    env: opts.env ?? w.env(),
    input: opts.input,
    // stdin is /dev/null unless input is given: a bash whose stdin is a socket takes itself for a remote shell.
    stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: opts.timeoutMs ?? 30_000,
    killSignal: 'SIGKILL',
  });
  if (r.error !== undefined) throw r.error;
  return { status: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr };
}

/** Start the launcher under `shell` without waiting (signals, pid): stdout is collected by the caller. */
export function launchAsync(w: World, shell: Shell, args: readonly string[], opts: LaunchOptions = {}): ChildProcess {
  const [cmd, ...pre] = shell.argv;
  if (cmd === undefined) throw new Error('empty shell');
  return spawn(cmd, [...pre, opts.path ?? w.launcher, ...args], { cwd: opts.cwd ?? w.cwd, env: opts.env ?? w.env(), stdio: ['pipe', 'pipe', 'pipe'] });
}

/** The environment that makes the stub run `program` (a path to a .mjs file) with `targets` available to it. */
export function program(path: string, targets: Readonly<Record<string, string>> = {}): Record<string, string> {
  return { ZTEST_PROGRAM: path, ZTEST_TARGETS: JSON.stringify(targets) };
}
