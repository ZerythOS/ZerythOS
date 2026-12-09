// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// P0 exit gate (atlas-redesign 8.2): the built binary boots, end to end, as a user would get it.
//   1. scripts/build.mjs bundles src/cli/main.ts with the native esbuild binary (it proves that itself);
//   2. `npm pack` makes the tarball; `npm install` puts it into a fresh temp project, offline, with the two runtime
//      dependencies seeded from this checkout's lockfile-verified node_modules (no registry access in the test);
//   3. the installed bin (node_modules/.bin/zeryth, run through its shebang) is started as a separate process, with a
//      minimal environment and a hermetic HOME/XDG, against the mock provider running as another separate process.
// Assertions: --version prints the version, the AGPL notice, the trademark notice and every third-party notice
// (the source URL, each inlined package) and every file it names exists in the installation; `config check` loads
// a config that points at the mock and reports it; the mock receives nothing from the binary (there is no engine or
// net/ yet, so P0 boot must not send a byte); the bundle still runs with zod and yaml removed from the installation
// (they are compiled in); and the installed bundle gives the same output when run under Node's permission model with
// read access to the installation and the config only, so for these commands it needs no network, child process,
// worker or write access (the same flags are shown to deny a connection to the mock and a child process).
// The work directory is under <repo>/.tmp/ (gitignored), not the system temp dir: the installed bin is executed, and a
// hardened /tmp is often mounted noexec.
// Not covered here (P1): a model call through net/, the record-vs-mock byte check, the netns/strace egress proof (A-12),
// and enforcing the permission model on the shipped binary itself.
import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUNTIME_DEPS = ['yaml', 'zod'];

const PackageJson = z.looseObject({ name: z.string(), version: z.string(), dependencies: z.record(z.string(), z.string()).optional() });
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
const CheckOk = z.strictObject({
  ok: z.literal(true),
  command: z.literal('config check'),
  version: z.string(),
  source: z.enum(['file', 'defaults']),
  root: z.string(),
  providers: z.array(z.strictObject({ id: z.string(), kind: z.string(), baseURL: z.string() })),
});
const CheckFail = z.strictObject({
  ok: z.literal(false),
  command: z.literal('config check'),
  issues: z.array(z.strictObject({ path: z.string(), code: z.string(), message: z.string() })).min(1),
});

const pkg = PackageJson.parse(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')));

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function run(cmd: string, args: readonly string[], opts: { cwd: string; env: NodeJS.ProcessEnv }): Run {
  const r = spawnSync(cmd, args, { cwd: opts.cwd, env: opts.env, encoding: 'utf8', timeout: 240_000, maxBuffer: 64 * 1024 * 1024 });
  if (r.error !== undefined) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function must(r: Run, what: string): Run {
  if (r.status !== 0) throw new Error(what + ' exited ' + String(r.status) + '\n' + r.stdout.slice(-4000) + '\n' + r.stderr.slice(-4000));
  return r;
}

/** A separate process speaking the line protocol of test/support/mock-provider-process.ts. */
class MockProcess {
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
function probe(url: string): Promise<number> {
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

let work = '';
let install = '';
let bin = '';
let home = '';
let configDir = '';
let mock: MockProcess | undefined;
let mockUrl = '';
let tarballFiles: string[] = [];

/** The binary's whole environment: nothing from the test process except PATH (to find node for the shebang). */
function binEnv(): NodeJS.ProcessEnv {
  return { PATH: process.env['PATH'] ?? '', HOME: home, XDG_CONFIG_HOME: configDir, TMPDIR: join(work, 'tmp'), LANG: 'C' };
}

function zeryth(args: readonly string[]): Run {
  return run(bin, args, { cwd: work, env: binEnv() });
}

beforeAll(async () => {
  mkdirSync(join(ROOT, '.tmp'), { recursive: true });
  work = realpathSync(mkdtempSync(join(ROOT, '.tmp', 'zeryth-e2e-')));
  for (const d of ['tmp', 'pack', 'install/seed', 'home', 'config/zeryth', 'npm-cache']) mkdirSync(join(work, d), { recursive: true });
  home = join(work, 'home');
  configDir = join(work, 'config');
  install = join(work, 'install');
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
  tarballFiles = (report[0]?.files ?? []).map((f) => f.path).sort();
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
  bin = join(install, 'node_modules', '.bin', 'zeryth');
  expect(existsSync(bin)).toBe(true);

  // 4. The mock provider, as its own process.
  const child = spawn(process.execPath, [join(ROOT, 'test', 'support', 'mock-provider-process.ts')], {
    cwd: work,
    env: { PATH: process.env['PATH'] ?? '', HOME: home, TMPDIR: join(work, 'tmp') },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stderr.resume();
  mock = new MockProcess(child);
  const ready = Ready.parse(JSON.parse(await mock.next()));
  expect(ready.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(ready.pid).not.toBe(process.pid);
  mockUrl = ready.url;
  expect(await probe(ready.url)).toBe(500);
  expect((await mock.report()).requests).toBe(1);
  writeFileSync(
    join(configDir, 'zeryth', 'config.yaml'),
    ['providers:', '  - id: mock', '    kind: anthropic-messages', '    baseURL: ' + ready.url + '/v1', ''].join('\n'),
  );
});

afterAll(async () => {
  try {
    if (mock !== undefined && mock.child.exitCode === null) await mock.stop();
  } finally {
    if (work !== '') rmSync(work, { recursive: true, force: true });
  }
});

describe('the packed zeryth binary (P0 boot smoke)', () => {
  it('packs exactly the bundle, the notices, the licence and the manifest', () => {
    expect(tarballFiles).toEqual(['LICENSE', 'README.md', 'TRADEMARKS.md', 'dist/THIRD_PARTY_NOTICES', 'dist/zeryth.mjs', 'package.json']);
  });

  it('zeryth --version prints the version, AGPL, trademark and third-party notices, and every named file is installed', () => {
    const r = zeryth(['--version']);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const out = r.stdout;
    const lines = out.split('\n');
    expect(lines[0]).toBe('zeryth ' + pkg.version);
    expect(out).toContain('GNU Affero General Public License, version 3 or (at your option) any later version');
    expect(out).toContain('(AGPL-3.0-or-later). This program comes with ABSOLUTELY NO WARRANTY');
    expect(out).toContain('"ZerythOS" is an unregistered trademark of the ZerythOS project');
    expect(lines).toContain('Source code: https://github.com/ZerythOS/ZerythOS/tree/v' + pkg.version);
    expect(lines).toContain('This is free software: you may redistribute and/or modify it under the terms of the GNU Affero General Public License, version 3 or later.');
    for (const gone of ['pi-tui', 'kimi-code', 'Zechner', 'Moonshot']) expect(out).not.toContain(gone);

    const pkgDir = join(install, 'node_modules', 'zerythos');
    const named = (label: string): string => {
      const line = lines.find((l) => l.trimStart().startsWith(label));
      if (line === undefined) throw new Error('no "' + label + '" line in --version output');
      return line.slice(line.indexOf(label) + label.length).trim();
    };
    expect(named('Licence text:')).toBe(join(pkgDir, 'LICENSE'));
    expect(named('Policy:')).toBe(join(pkgDir, 'TRADEMARKS.md'));
    expect(named('Third-party notices:')).toBe(join(pkgDir, 'dist', 'THIRD_PARTY_NOTICES'));
    expect(readFileSync(join(pkgDir, 'LICENSE'))).toEqual(readFileSync(join(ROOT, 'LICENSE')));
    expect(readFileSync(join(pkgDir, 'TRADEMARKS.md'))).toEqual(readFileSync(join(ROOT, 'TRADEMARKS.md')));

    // The shipped notices: the repository file, then the verbatim licence of every inlined package.
    const shipped = readFileSync(join(pkgDir, 'dist', 'THIRD_PARTY_NOTICES'), 'utf8');
    expect(shipped.startsWith(readFileSync(join(ROOT, 'THIRD_PARTY_NOTICES'), 'utf8').trimEnd())).toBe(true);
    for (const dep of RUNTIME_DEPS) {
      const depPkg = PackageJson.parse(JSON.parse(readFileSync(join(ROOT, 'node_modules', dep, 'package.json'), 'utf8')));
      const licence = readFileSync(join(ROOT, 'node_modules', dep, 'LICENSE'), 'utf8');
      const copyright = licence.split('\n').map((l) => l.trim()).find((l) => /^copyright\b/i.test(l)) ?? 'no copyright line';
      expect(shipped).toContain(licence.trimEnd());
      expect(out).toContain(dep + ' ' + depPkg.version + ' (');
      expect(out).toContain(copyright + ' [inlined]');
    }
  });

  it('boots against the mock provider: config check reports the mock and the binary sends it nothing', async () => {
    if (mock === undefined) throw new Error('mock not started');
    const before = await mock.report();
    const r = zeryth(['config', 'check']);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const ok = CheckOk.parse(JSON.parse(r.stdout));
    expect(ok.version).toBe(pkg.version);
    expect(ok.source).toBe('file');
    expect(ok.root).toBe(join(configDir, 'zeryth'));
    expect(ok.providers).toHaveLength(1);
    expect(ok.providers[0]?.id).toBe('mock');
    expect(ok.providers[0]?.baseURL).toBe(new URL(mockUrl + '/v1').href);
    const after = await mock.report();
    expect(after.errors).toEqual([]);
    expect(after.requests).toBe(before.requests);
    expect(after.seen).toEqual(before.seen);
  });

  it('fails loudly on a bad config and on bad usage', () => {
    const cfg = join(configDir, 'zeryth', 'config.yaml');
    const good = readFileSync(cfg, 'utf8');
    try {
      writeFileSync(cfg, 'providers:\n  - id: mock\n    kind: anthropic-messages\n    baseURL: http://198.51.100.7/v1\n');
      const bad = zeryth(['config', 'check']);
      expect(bad.status).toBe(1);
      const fail = CheckFail.parse(JSON.parse(bad.stdout));
      expect(fail.issues[0]?.path).toBe('providers[0].baseURL');
    } finally {
      writeFileSync(cfg, good);
    }
    const none = zeryth([]);
    expect(none.status).toBe(2);
    expect(none.stderr).toContain('usage: zeryth <command>');
    const unknown = zeryth(['--frobnicate']);
    expect(unknown.status).toBe(2);
  });

  it('gives the same output under the Node permission model with read access to the installation and the config only', async () => {
    if (mock === undefined) throw new Error('mock not started');
    const pkgDir = join(install, 'node_modules', 'zerythos');
    const entry = join(pkgDir, 'dist', 'zeryth.mjs');
    const perm = ['--permission', '--allow-fs-read=' + pkgDir, '--allow-fs-read=' + configDir];
    const before = await mock.report();
    for (const args of [['--version'], ['config', 'check']]) {
      const plain = zeryth(args);
      const confined = run(process.execPath, [...perm, entry, ...args], { cwd: work, env: binEnv() });
      expect(confined.stderr).toBe('');
      expect(confined.status).toBe(0);
      expect(confined.stdout).toBe(plain.stdout);
    }
    // The same flags deny what the binary must not do: a connection to the mock, fetch, and a child process.
    const deny = [
      "const u = new URL(process.argv[1]); const s = require('node:net').connect(Number(u.port), u.hostname);",
      "s.on('error', (e) => { console.log('net', e.code);",
      "  fetch(process.argv[1] + '/v1/messages', { method: 'POST', body: '{}' }).catch((f) => { console.log('fetch', f.cause?.code);",
      "    try { require('node:child_process').execFileSync('/bin/sh', ['-c', 'true']); console.log('child ran'); } catch (c) { console.log('child', c.code); } }); });",
      "s.on('connect', () => { console.log('net connected'); s.destroy(); });",
    ].join('\n');
    const denied = run(process.execPath, [...perm, '-e', deny, mockUrl], { cwd: work, env: binEnv() });
    expect(denied.stdout).toBe('net ERR_ACCESS_DENIED\nfetch ERR_ACCESS_DENIED\nchild ERR_ACCESS_DENIED\n');
    const after = await mock.report();
    expect(after.requests).toBe(before.requests);
    expect(after.seen).toEqual(before.seen);
  });

  it('runs with zod and yaml removed from the installation (they are compiled into the bundle)', () => {
    for (const dep of RUNTIME_DEPS) rmSync(join(install, 'node_modules', dep), { recursive: true, force: true });
    expect(zeryth(['--version']).status).toBe(0);
    const r = zeryth(['config', 'check']);
    expect(r.status).toBe(0);
    expect(CheckOk.parse(JSON.parse(r.stdout)).providers).toHaveLength(1);
  });

  it('the mock provider shuts down cleanly and saw nothing but the probe', async () => {
    if (mock === undefined) throw new Error('mock not started');
    const last = await mock.stop();
    expect(last.errors).toEqual([]);
    expect(last.seen.map((s) => s.path)).toEqual(['/probe']);
  });
});
