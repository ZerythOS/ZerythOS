// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// The packed-binary fixture shared by the e2e files (test/e2e/boot.e2e.ts, test/security/*.e2e.ts). It was the body of
// boot.e2e.ts and moved here (P1-01, D9) with one change: the home and config roots are now created 0700 (a 0755 root
// would add a root-readable marker; no boot assertion changed), so each file can do its own build, pack and install:
//   1. scripts/build.mjs bundles src/cli/main.ts with the native esbuild binary (it proves that itself);
//   2. `npm pack` makes the tarball; `npm install` puts it into a fresh temp project, offline, with the two runtime
//      dependencies seeded from this checkout's lockfile-verified node_modules (no registry access in the test);
//   3. the installed bin (node_modules/.bin/zeryth, run through its shebang) is started as a separate process with a
//      minimal environment, against the mock provider running as another separate process.
// The work directory is under <repo>/.tmp/ (gitignored), not the system temp dir: the installed bin is executed, and a
// hardened /tmp is often mounted noexec.
//
// binEnv() never inherits the test process's environment except PATH (to find node for the shebang), so what the binary
// sees is exactly what a test sets. treeSnapshot() lets a test prove that a run changed nothing on disk.
import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { z } from 'zod';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const RUNTIME_DEPS = ['yaml', 'zod'];

export const PackageJson = z.looseObject({ name: z.string(), version: z.string(), dependencies: z.record(z.string(), z.string()).optional() });
const PackReport = z.array(z.looseObject({ filename: z.string(), files: z.array(z.looseObject({ path: z.string() })) })).length(1);
const Ready = z.strictObject({ ready: z.literal(true), url: z.string(), pid: z.number() });
const Report = z.strictObject({
  report: z.strictObject({
    requests: z.number(),
    unexpected: z.number(),
    errors: z.array(z.string()),
    seen: z.array(z.strictObject({ method: z.string(), path: z.string(), bytes: z.number() })),
  }),
});

export const Marker = z.strictObject({ id: z.string(), level: z.literal('red'), message: z.string() });
export const CheckOk = z.strictObject({
  ok: z.literal(true),
  command: z.literal('config check'),
  version: z.string(),
  source: z.enum(['file', 'defaults']),
  root: z.string(),
  dataRoot: z.string(),
  runtimeRoot: z.string(),
  runtimeSource: z.enum(['xdg', 'data-run']),
  umask: z.string(),
  umaskInherited: z.string(),
  permission: z.literal('on'),
  launcher: z.boolean(),
  mode: z.enum(['launcher', 'direct']),
  markers: z.array(Marker),
  providers: z.array(z.strictObject({ id: z.string(), kind: z.string(), baseURL: z.string() })),
});
export const CheckFail = z.strictObject({
  ok: z.literal(false),
  command: z.literal('config check'),
  issues: z.array(z.strictObject({ path: z.string(), code: z.string(), message: z.string() })).min(1),
});

export const pkg = PackageJson.parse(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')));

export interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export function run(cmd: string, args: readonly string[], opts: { cwd: string; env: NodeJS.ProcessEnv }): Run {
  const r = spawnSync(cmd, args, { cwd: opts.cwd, env: opts.env, encoding: 'utf8', timeout: 240_000, maxBuffer: 64 * 1024 * 1024 });
  if (r.error !== undefined) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

export function must(r: Run, what: string): Run {
  if (r.status !== 0) throw new Error(what + ' exited ' + String(r.status) + '\n' + r.stdout.slice(-4000) + '\n' + r.stderr.slice(-4000));
  return r;
}

/** A separate process speaking the line protocol of test/support/mock-provider-process.ts. */
export class MockProcess {
  private readonly queue: string[] = [];
  private waiters: Array<(line: string) => void> = [];
  constructor(readonly child: ChildProcessWithoutNullStreams) {
    createInterface({ input: child.stdout }).on('line', (line) => {
      const w = this.waiters.shift();
      if (w === undefined) this.queue.push(line);
      else w(line);
    });
  }

  next(timeoutMs = 20_000): Promise<string> {
    const queued = this.queue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise((resolveLine, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('mock process: no output within ' + String(timeoutMs) + ' ms'));
      }, timeoutMs);
      this.waiters.push((line) => {
        clearTimeout(timer);
        resolveLine(line);
      });
    });
  }

  async report(): Promise<z.output<typeof Report>['report']> {
    this.child.stdin.write('report\n');
    return Report.parse(JSON.parse(await this.next())).report;
  }

  async stop(): Promise<z.output<typeof Report>['report']> {
    const exited = new Promise<number | null>((done) => this.child.once('exit', (code) => {
      done(code);
    }));
    this.child.stdin.end();
    const last = Report.parse(JSON.parse(await this.next())).report;
    expect(await exited).toBe(0);
    return last;
  }
}

/** GET from the test process (loopback, allowed by the network guard): proves the mock is listening and counting. */
export function probe(url: string): Promise<number> {
  return new Promise((done, reject) => {
    const req = request(url + '/probe', { method: 'GET' }, (res) => {
      res.resume();
      res.on('end', () => {
        done(res.statusCode ?? 0);
      });
    });
    req.on('error', reject);
    req.end();
  });
}

export interface Packed {
  /** The private work directory, under <repo>/.tmp/. */
  readonly work: string;
  /** The project the tarball was installed into. */
  readonly install: string;
  /** <install>/node_modules/.bin/zeryth */
  readonly bin: string;
  /** <install>/node_modules/zerythos */
  readonly pkgDir: string;
  /** The installed bundle, <pkgDir>/dist/zeryth.mjs. */
  readonly entry: string;
  readonly home: string;
  /** An empty working directory of its own: not the work directory, which holds the home, the config root and the install. */
  readonly cwd: string;
  /** XDG_CONFIG_HOME (the config root is <configDir>/zeryth). */
  readonly configDir: string;
  readonly tarballFiles: readonly string[];
}

/** Build, pack and install into a fresh private work directory. Call from beforeAll; remove with removePacked(). */
export function installPacked(): Packed {
  mkdirSync(join(ROOT, '.tmp'), { recursive: true });
  const work = realpathSync(mkdtempSync(join(ROOT, '.tmp', 'zeryth-e2e-')));
  for (const d of ['tmp', 'pack', 'install/seed', 'npm-cache']) mkdirSync(join(work, d), { recursive: true });
  // The user-owned roots are 0700, as a real install keeps them (a 0755 root would show a root-readable marker).
  for (const d of ['home', 'config/zeryth', 'cwd']) mkdirSync(join(work, d), { recursive: true, mode: 0o700 });
  const home = join(work, 'home');
  const configDir = join(work, 'config');
  const install = join(work, 'install');
  const npmEnv: NodeJS.ProcessEnv = {
    PATH: process.env['PATH'] ?? '',
    HOME: home,
    TMPDIR: join(work, 'tmp'),
    npm_config_cache: join(work, 'npm-cache'),
    npm_config_userconfig: join(work, 'no-user-npmrc'),
    npm_config_globalconfig: join(work, 'no-global-npmrc'),
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
  };

  // 1. Build (the script verifies the native esbuild binary and smoke-runs the bundle).
  const built = must(run(process.execPath, ['scripts/build.mjs'], { cwd: ROOT, env: npmEnv }), 'build');
  expect(built.stdout).toContain('JS API, package.json pin and native binary agree');
  expect(built.stdout).toContain('build: smoke ok: zeryth ' + pkg.version);

  // 2. Pack.
  const packed = must(run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', join(work, 'pack')], { cwd: ROOT, env: npmEnv }), 'npm pack');
  const report = PackReport.parse(JSON.parse(packed.stdout));
  const tarball = join(work, 'pack', report[0]?.filename ?? 'missing');
  const tarballFiles = (report[0]?.files ?? []).map((f) => f.path).sort();
  expect(existsSync(tarball)).toBe(true);

  // 3. Install the tarball offline into a fresh project. The runtime dependencies come from this checkout (installed by
  //    npm ci from the lockfile) as local file: packages; the tarball itself is installed exactly as a user would.
  const seeded: Record<string, string> = {};
  for (const dep of RUNTIME_DEPS) {
    must(run('cp', ['-R', join(ROOT, 'node_modules', dep), join(install, 'seed', dep)], { cwd: ROOT, env: npmEnv }), 'seed ' + dep);
    seeded[dep] = 'file:seed/' + dep;
  }
  expect(Object.keys(pkg.dependencies ?? {}).sort()).toEqual(RUNTIME_DEPS);
  writeFileSync(join(install, 'package.json'), JSON.stringify({ name: 'zeryth-e2e-install', version: '0.0.0', private: true, dependencies: seeded }));
  must(run('npm', ['install', '--offline', '--ignore-scripts', '--install-links=true', '--no-audit', '--no-fund', tarball], { cwd: install, env: npmEnv }), 'npm install');
  const bin = join(install, 'node_modules', '.bin', 'zeryth');
  expect(existsSync(bin)).toBe(true);
  const pkgDir = join(install, 'node_modules', 'zerythos');
  return { work, install, bin, pkgDir, entry: join(pkgDir, 'dist', 'zeryth.mjs'), home, cwd: join(work, 'cwd'), configDir, tarballFiles };
}

/** Remove the work directory (afterAll). */
export function removePacked(p: Packed | undefined): void {
  if (p !== undefined && p.work !== '') rmSync(p.work, { recursive: true, force: true });
}

/** Start the mock provider as its own process and prove it listens and counts. */
export async function startMock(p: Packed): Promise<{ readonly mock: MockProcess; readonly url: string }> {
  const child = spawn(process.execPath, [join(ROOT, 'test', 'support', 'mock-provider-process.ts')], {
    cwd: p.work,
    env: { PATH: process.env['PATH'] ?? '', HOME: p.home, TMPDIR: join(p.work, 'tmp') },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stderr.resume();
  const mock = new MockProcess(child);
  const ready = Ready.parse(JSON.parse(await mock.next()));
  expect(ready.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(ready.pid).not.toBe(process.pid);
  expect(await probe(ready.url)).toBe(500);
  expect((await mock.report()).requests).toBe(1);
  return { mock, url: ready.url };
}

export interface EnvOptions {
  /** Variables to add or override. Values are passed as given (an empty string is a present, empty variable). */
  readonly set?: Readonly<Record<string, string>>;
  /** Variables to remove from the base set. */
  readonly unset?: readonly string[];
}

function applyEnv(base: NodeJS.ProcessEnv, opts: EnvOptions): NodeJS.ProcessEnv {
  const env = { ...base };
  for (const name of opts.unset ?? []) delete env[name];
  for (const [name, value] of Object.entries(opts.set ?? {})) env[name] = value;
  return env;
}

/** The binary's whole environment: nothing from the test process except PATH (to find node for the shebang). */
export function binEnv(p: Packed, opts: EnvOptions = {}): NodeJS.ProcessEnv {
  return applyEnv({ PATH: process.env['PATH'] ?? '', HOME: p.home, XDG_CONFIG_HOME: p.configDir, TMPDIR: join(p.work, 'tmp'), LANG: 'C' }, opts);
}

/** Run the installed bin (the launcher, through the npm .bin link). The default cwd is the packed fixture's empty cwd directory. */
export function runBin(p: Packed, args: readonly string[], opts: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv } = {}): Run {
  return run(p.bin, args, { cwd: opts.cwd ?? p.cwd, env: opts.env ?? binEnv(p) });
}

/** Run the installed bin through `sh`, with the given inherited umask ("027"): the shell sets it, then execs the bin. */
export function runBinWithUmask(
  p: Packed,
  umask: string,
  args: readonly string[],
  opts: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
  command: readonly string[] = [p.bin],
): Run {
  return run('sh', ['-c', 'umask "$1"; shift; exec "$@"', 'sh', umask, ...command, ...args], opts);
}

/** Run the installed bundle under node --permission with the given extra flags (read grants), as a separate process. */
export function runConfined(p: Packed, flags: readonly string[], args: readonly string[], opts: { readonly cwd: string; readonly env: NodeJS.ProcessEnv }): Run {
  return run(process.execPath, ['--permission', ...flags, p.entry, ...args], opts);
}

/**
 * Run the installed bundle with node directly, with exactly these node flags (the launcher is not involved): the way to
 * show what the bundle's own self-check does when it is started without it. Pass `--permission` yourself, or not.
 */
export function runDirect(p: Packed, nodeFlags: readonly string[], args: readonly string[], opts: { readonly cwd: string; readonly env: NodeJS.ProcessEnv }): Run {
  return run(process.execPath, [...nodeFlags, p.entry, ...args], opts);
}

// --- a hermetic scenario, and proof that a run changed nothing -----------------------------------------------------

/** type, mode, size, mtime (ns) and inode of every entry under each root, by path. An unreadable directory is recorded as such. */
export type TreeSnapshot = Readonly<Record<string, string>>;

function describeEntry(path: string, out: Record<string, string>): void {
  const st = lstatSync(path, { bigint: true });
  const type = st.isDirectory() ? 'dir' : st.isSymbolicLink() ? 'link' : st.isFile() ? 'file' : 'other';
  out[path] = [type, (st.mode & 0o7777n).toString(8), st.size.toString(), st.mtimeNs.toString(), st.ino.toString()].join(' ');
  if (!st.isDirectory()) return;
  let names: string[];
  try {
    names = readdirSync(path).sort();
  } catch (e) {
    out[path] += ' unreadable:' + (typeof e === 'object' && e !== null && 'code' in e ? String(e.code) : 'unknown');
    return;
  }
  for (const name of names) describeEntry(join(path, name), out);
}

export function treeSnapshot(...roots: readonly string[]): TreeSnapshot {
  const out: Record<string, string> = {};
  for (const root of roots) describeEntry(root, out);
  return out;
}

let scenarioCounter = 0;

/** A private HOME, XDG dirs and cwd, all 0700 and empty; the roots inside them are NOT created. */
export interface Scenario {
  readonly dir: string;
  readonly home: string;
  readonly xdgConfig: string;
  readonly xdgData: string;
  readonly xdgRuntime: string;
  readonly cwd: string;
  readonly configRoot: string;
  readonly dataRoot: string;
  /** <xdgRuntime>/zeryth: the runtime root when XDG_RUNTIME_DIR is set to xdgRuntime. */
  readonly runtimeRoot: string;
  /** <dataRoot>/run: the runtime root when XDG_RUNTIME_DIR is unset. */
  readonly fallbackRuntimeRoot: string;
  /** The binary's environment for this scenario: HOME, the three XDG dirs, TMPDIR, PATH, LANG; then `opts`. */
  env(opts?: EnvOptions): NodeJS.ProcessEnv;
}

export function makeScenario(p: Packed, label: string): Scenario {
  scenarioCounter += 1;
  const dir = join(p.work, 'scn', String(scenarioCounter) + '-' + label.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const home = join(dir, 'home');
  const xdgConfig = join(dir, 'config');
  const xdgData = join(dir, 'data');
  const xdgRuntime = join(dir, 'runtime');
  const cwd = join(dir, 'cwd');
  for (const d of [home, xdgConfig, xdgData, xdgRuntime, cwd]) {
    mkdirSync(d);
    chmodSync(d, 0o700);
  }
  chmodSync(dir, 0o700);
  const dataRoot = join(xdgData, 'zeryth');
  return {
    dir,
    home,
    xdgConfig,
    xdgData,
    xdgRuntime,
    cwd,
    configRoot: join(xdgConfig, 'zeryth'),
    dataRoot,
    runtimeRoot: join(xdgRuntime, 'zeryth'),
    fallbackRuntimeRoot: join(dataRoot, 'run'),
    env(opts = {}) {
      return applyEnv(
        {
          PATH: process.env['PATH'] ?? '',
          HOME: home,
          XDG_CONFIG_HOME: xdgConfig,
          XDG_DATA_HOME: xdgData,
          XDG_RUNTIME_DIR: xdgRuntime,
          TMPDIR: join(p.work, 'tmp'),
          LANG: 'C',
        },
        opts,
      );
    },
  };
}

/**
 * Run the bin in a scenario and prove it changed nothing (T-4): a snapshot of the whole scenario directory (HOME, the XDG
 * dirs and the cwd) before and after must be identical in type, mode, size, mtime and inode. A refusal is no exception, so
 * a "repair" (chmod 0755 -> 0700) or a touched mtime fails here.
 */
export function runChecked(
  p: Packed,
  scn: Scenario,
  args: readonly string[],
  opts: { readonly env?: NodeJS.ProcessEnv; readonly umask?: string } = {},
): Run {
  const env = opts.env ?? scn.env();
  const before = treeSnapshot(scn.dir);
  const r = opts.umask === undefined ? runBin(p, args, { cwd: scn.cwd, env }) : runBinWithUmask(p, opts.umask, args, { cwd: scn.cwd, env });
  const after = treeSnapshot(scn.dir);
  expect(after, 'the run changed something under ' + scn.dir).toEqual(before);
  return r;
}
