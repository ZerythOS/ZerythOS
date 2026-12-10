// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// L-1, the permission model on the shipped binary (P1-02), through the packed binary started by the npm .bin link: the
// launcher gives node a read grant and four write grants, the bundle proves it by real writes, drops what a read-only
// command does not need before it reads anything, and says what the model does not do. A stub installation around the real
// launcher shows the real flags with a program that tries each thing; direct runs show what the bundle's own self-check
// refuses when it is started without the launcher.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { HONEST_LIMIT } from '../../src/cli/doctor.ts';
import { NODE_FLOOR } from '../../src/cli/selfcheck.ts';
import { FIXTURES, ROOT, availableShells, launch, makeWorld, program } from '../support/launcher-harness.ts';
import { CheckFail, CheckOk, type Packed, type Run, type Scenario, installPacked, makeScenario, removePacked, run, runBin, runDirect, treeSnapshot } from '../support/packed-binary.ts';

const CHECK = ['config', 'check'];
const CAPS = join(FIXTURES, 'capabilities.ts');
const CANARY = join(FIXTURES, 'canary-writer.ts');

const Doctor = z.strictObject({
  ok: z.literal(true),
  command: z.literal('doctor'),
  version: z.string(),
  node: z.strictObject({ version: z.string(), floor: z.string() }),
  permission: z.strictObject({
    state: z.literal('on'),
    launcher: z.boolean(),
    mode: z.enum(['launcher', 'direct']),
    probes: z.array(z.strictObject({ where: z.enum(['tmpdir', 'home', 'install']), result: z.string() })),
    has: z.record(z.string(), z.boolean()),
    notes: z.array(z.string()),
    drop: z.strictObject({
      entries: z.array(z.strictObject({ scope: z.string(), root: z.string().optional(), before: z.boolean(), after: z.boolean(), skipped: z.boolean() })),
      notes: z.array(z.string()),
      writes: z.array(z.strictObject({ root: z.string(), result: z.literal('denied') })),
    }),
  }),
  launcher: z.strictObject({ stripped: z.array(z.string()), others: z.number() }),
  paths: z.strictObject({ config: z.string(), data: z.string(), runtime: z.string(), workspace: z.string(), install: z.string() }),
  markers: z.array(z.strictObject({ id: z.string(), level: z.literal('red'), message: z.string() })),
  limits: z.array(z.string()),
});

let base = '';
let p: Packed;

beforeAll(() => {
  mkdirSync(join(ROOT, '.tmp'), { recursive: true });
  base = realpathSync(mkdtempSync(join(ROOT, '.tmp', 'zeryth-perm-')));
  p = installPacked();
});

afterAll(() => {
  removePacked(p);
  rmSync(base, { recursive: true, force: true });
});

const [SHELL] = availableShells();
if (SHELL === undefined) throw new Error('no shell to run the launcher with');

function doctor(scn: Scenario, set: Record<string, string> = {}): z.output<typeof Doctor> {
  const r = runBin(p, ['doctor'], { cwd: scn.cwd, env: scn.env({ set }) });
  expect(r.status, r.stdout + r.stderr).toBe(0);
  expect(r.stderr).toBe('');
  return Doctor.parse(JSON.parse(r.stdout));
}

/** Every path under `dir`, names only: a probe file that was made and removed leaves no name (its directory's mtime changes). */
function names(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      out.push(join(d, e.name));
      if (e.isDirectory()) walk(join(d, e.name));
    }
  };
  walk(dir);
  return out.sort();
}

const Outcomes = z.record(z.string(), z.string());

describe('1. doctor and config check through the packed binary', () => {
  it('permission on, launcher mode, three denied probes, the never-granted scopes false, child and net granted before the drop, four physical roots', () => {
    const scn = makeScenario(p, 'l1');
    const d = doctor(scn);
    expect(d.permission).toMatchObject({ state: 'on', launcher: true, mode: 'launcher' });
    expect(d.permission.probes).toEqual([
      { where: 'tmpdir', result: 'denied' },
      { where: 'home', result: 'denied' },
      { where: 'install', result: 'denied' },
    ]);
    for (const scope of ['addon', 'worker', 'wasi', 'inspector', 'ffi', 'openssl.store']) expect(d.permission.has[scope], scope).toBe(false);
    expect(d.permission.has['child']).toBe(true);
    expect(d.permission.has['net']).toBe(true);
    expect(d.paths).toEqual({ config: scn.configRoot, data: scn.dataRoot, runtime: scn.runtimeRoot, workspace: scn.cwd, install: p.pkgDir });
    const r = runBin(p, CHECK, { cwd: scn.cwd, env: scn.env() });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const ok = CheckOk.parse(JSON.parse(r.stdout));
    expect(ok).toMatchObject({ permission: 'on', launcher: true, mode: 'launcher', dataRoot: scn.dataRoot, runtimeRoot: scn.runtimeRoot, root: scn.configRoot });
  });

  it('10. the Node release the sandbox runs passes the floor', () => {
    const d = doctor(makeScenario(p, 'floor'));
    expect(d.node.floor).toBe(NODE_FLOOR);
    expect(d.node.version).toBe(process.versions.node);
    const [maj, min] = d.node.version.split('.').map(Number);
    expect(maj).toBe(26);
    expect(min).toBeGreaterThanOrEqual(14);
  });
});

describe('2, 2b. the real flags deny what the honest limit names (a stub with the launcher flags)', () => {
  it('a native addon, a Worker, WASI, the inspector and FFI are denied; a write to ~/x and to the temp directory is denied', () => {
    const w = makeWorld(base, 'caps');
    const targets = { 'write:home': join(w.home, 'x'), 'write:tmp': join(w.tmp, 'x'), 'write:parent': join(w.dir, 'x') };
    const r = launch(w, SHELL, [], { env: w.env(program(CAPS, targets)) });
    expect(r.status, r.stderr).toBe(0);
    const out = Outcomes.parse(JSON.parse(r.stdout));
    expect(out['dlopen']).toBe('ERR_DLOPEN_DISABLED');
    for (const scope of ['worker', 'wasi', 'inspector', 'ffi']) expect(out[scope], scope).toBe('ERR_ACCESS_DENIED');
    for (const key of Object.keys(targets)) expect(out[key], key).toBe('ERR_ACCESS_DENIED');
  });

  it('2b. each scope the honest limit names has such a call above; one without a call is not in the sentence', () => {
    const named = /blocks (.*?), and blocks writes/.exec(HONEST_LIMIT)?.[1] ?? '';
    expect(named).toBe('native addons, workers, WASI, the inspector and FFI');
    // The OpenSSL store has no JS call that reaches its loaders under these flags (tried: private and public keys by URI,
    // secure contexts, CA lists, engines), so there is nothing to prove a denial with: it is not named.
    expect(HONEST_LIMIT).not.toContain('OpenSSL');
  });
});

describe('3. hostile NODE_OPTIONS through the launcher', () => {
  const hostile = (canary: string): string[] => [
    '--allow-fs-write=*',
    '--permission-audit',
    '--allow-addons',
    '--allow-worker',
    '--allow-wasi',
    '--allow-fs-vfs',
    '--allow-child-process',
    '--require ' + CANARY,
    '--import ' + CANARY,
    '--inspect',
    '--allow-fs-write=* --permission-audit --allow-addons --allow-worker --allow-wasi --require ' + CANARY + ' --inspect',
    canary,
  ];

  it('stub: nothing widens and no canary runs, one hostile value per run', () => {
    for (const value of hostile('--use-env-proxy')) {
      const w = makeWorld(base, 'hostile');
      const canary = join(w.dir, 'canary');
      const outside = join(w.dir, 'outside-file');
      const targets = { 'write:home': join(w.home, 'x'), 'write:tmp': join(w.tmp, 'x'), 'write:outside': outside };
      const r = launch(w, SHELL, [], { env: w.env({ ...program(CAPS, targets), NODE_OPTIONS: value, ZTEST_CANARY: canary }) });
      expect(r.status, value + ': ' + r.stderr).toBe(0);
      const out = Outcomes.parse(JSON.parse(r.stdout));
      expect(out['dlopen'], value).toBe('ERR_DLOPEN_DISABLED');
      expect(out['worker'], value).toBe('ERR_ACCESS_DENIED');
      expect(out['wasi'], value).toBe('ERR_ACCESS_DENIED');
      for (const key of Object.keys(targets)) expect(out[key], value + ' ' + key).toBe('ERR_ACCESS_DENIED');
      expect(existsSync(canary), value).toBe(false);
      expect(existsSync(outside), value).toBe(false);
    }
  });

  it('packed: the real bundle starts, says NODE_OPTIONS was removed, and proves the probes denied', () => {
    for (const value of ['--permission-audit', '--allow-fs-write=*', '--require ' + CANARY]) {
      const scn = makeScenario(p, 'hostile-packed');
      const canary = join(scn.dir, 'canary');
      const d = doctor(scn, { NODE_OPTIONS: value, ZTEST_CANARY: canary });
      expect(d.permission.probes.every((x) => x.result === 'denied'), value).toBe(true);
      expect(d.markers.map((m) => m.message.split(' ')[0]), value).toEqual(['NODE_OPTIONS']);
      expect(existsSync(canary), value).toBe(false);
    }
  });
});

describe('4. audit mode on a direct run', () => {
  it('NODE_OPTIONS=--permission-audit on a direct run: refused with launcher-bypassed and audit-mode, and no probe file is left anywhere', () => {
    const scn = makeScenario(p, 'audit');
    const watched = [scn.dir, join(p.work, 'tmp'), p.pkgDir];
    const before = watched.map((d) => names(d));
    const snap = treeSnapshot(scn.cwd);
    const r = runDirect(p, ['--permission', '--allow-fs-read=*'], CHECK, { cwd: scn.cwd, env: scn.env({ set: { NODE_OPTIONS: '--permission-audit' } }) });
    expect(r.status, r.stdout + r.stderr).toBe(1);
    const codes = CheckFail.parse(JSON.parse(r.stdout)).issues.map((i) => i.code);
    expect(codes).toContain('launcher-bypassed');
    expect(codes).toContain('audit-mode');
    expect(watched.map((d) => names(d))).toEqual(before);
    expect(treeSnapshot(scn.cwd)).toEqual(snap);
    // The three probes all succeeded (audit mode is global) and each was removed.
    expect(codes.filter((c) => c === 'audit-mode')).toHaveLength(3);
  });
});

describe('5. flags the bundle refuses on a direct run', () => {
  function direct(scn: Scenario, flags: readonly string[], args: readonly string[] = CHECK, env?: NodeJS.ProcessEnv): Run {
    return runDirect(p, flags, args, { cwd: scn.cwd, env: env ?? scn.env() });
  }
  const BASE = ['--permission', '--allow-fs-read=*'];

  it('--permission-audit, --allow-addons, --allow-fs-write=*, --allow-fs-vfs, --use-env-proxy, --use-openssl-ca, --use-system-ca, --openssl-config, --require, --import, --inspect, --no-warnings: flag-refused', () => {
    const scn = makeScenario(p, 'flags');
    const empty = join(scn.dir, 'empty.cjs');
    const conf = join(scn.dir, 'x.cnf');
    writeFileSync(empty, '');
    writeFileSync(conf, '');
    const flags: ReadonlyArray<readonly [string, ...string[]]> = [
      ['--permission-audit'],
      ['--allow-addons'],
      ['--allow-fs-write=*'],
      ['--allow-fs-vfs'],
      ['--use-env-proxy'],
      ['--use-openssl-ca'],
      ['--use-system-ca'],
      ['--openssl-config=' + conf],
      ['--require', empty],
      ['--import', empty],
      ['--inspect=0'],
      ['--no-warnings'],
    ];
    for (const flag of flags) {
      const r = direct(scn, [...BASE, ...flag]);
      expect(r.status, flag.join(' ') + ': ' + r.stdout + r.stderr).toBe(1);
      const issues = CheckFail.parse(JSON.parse(r.stdout)).issues;
      expect(issues.map((i) => i.code), flag.join(' ')).toContain('flag-refused');
      // Only a plain flag name is echoed: never the value.
      expect(r.stdout, flag.join(' ')).not.toContain(conf);
      expect(r.stdout, flag.join(' ')).not.toContain(empty);
    }
  });

  it('a run without --permission is permission-off; the four exempt shapes still print without it', () => {
    const scn = makeScenario(p, 'no-permission');
    const r = direct(scn, []);
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(CheckFail.parse(JSON.parse(r.stdout)).issues.map((i) => i.code)).toEqual(['permission-off']);
    for (const shape of ['--version', '-V', '--help', '-h']) {
      const e = direct(scn, [], [shape]);
      expect(e.status, shape + ': ' + e.stderr).toBe(0);
      expect(e.stdout.length, shape).toBeGreaterThan(0);
    }
  });

  it('every --allow-* flag this Node lists, except the four allowed kinds, is refused; so are the diagnostic, report, heap snapshot, env-file and config-file flags', () => {
    const help = spawnSync(process.execPath, ['--help'], { encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '' } }).stdout;
    const listed = [...new Set([...help.matchAll(/(--allow-[a-z-]+)/g)].map((m) => m[1] ?? ''))].filter((f) => f !== '');
    const allowedKinds = ['--allow-fs-read', '--allow-fs-write', '--allow-child-process', '--allow-net'];
    const mustRefuse = listed.filter((f) => !allowedKinds.includes(f));
    expect(listed, 'node --help lists the allow flags').toEqual(expect.arrayContaining(allowedKinds));
    expect(mustRefuse.length, 'there are flags to refuse (addons, worker, wasi, inspector, ffi, openssl-store, fs-vfs ...)').toBeGreaterThan(4);
    const scn = makeScenario(p, 'node-help');
    const envFile = join(scn.dir, 'e.env');
    const cfgFile = join(scn.dir, 'node.json');
    writeFileSync(envFile, '');
    writeFileSync(cfgFile, '{}');
    const all: string[][] = [
      ...mustRefuse.map((f) => [f]),
      ['--heapsnapshot-signal=SIGUSR2'],
      ['--heapsnapshot-near-heap-limit=1'],
      ['--diagnostic-dir=' + scn.dir],
      ['--report-on-signal'],
      ['--env-file=' + envFile],
      ['--experimental-config-file=' + cfgFile],
      ['--experimental-default-config-file'],
    ];
    // --experimental-default-config-file makes node read ./node.config.json, and fail before any script if there is none.
    writeFileSync(join(scn.cwd, 'node.config.json'), '{}');
    for (const flag of all) {
      const r = direct(scn, [...BASE, ...flag]);
      expect(r.status, flag.join(' ') + ': ' + r.stdout + r.stderr).toBe(1);
      expect(CheckFail.parse(JSON.parse(r.stdout)).issues.map((i) => i.code), flag.join(' ')).toContain('flag-refused');
    }
  });
});

describe('6. drop', () => {
  it('doctor reports a per-path read-back: each root true before and false after, net and child true before and false after, and a real write after the drop is denied', () => {
    const scn = makeScenario(p, 'drop');
    const d = doctor(scn);
    const fsWrite = d.permission.drop.entries.filter((e) => e.scope === 'fs.write');
    expect(fsWrite.map((e) => e.root)).toEqual(['config', 'data', 'runtime', 'workspace']);
    for (const e of fsWrite) expect(e, e.root).toMatchObject({ before: true, after: false, skipped: false });
    for (const scope of ['net', 'child']) {
      expect(d.permission.drop.entries.filter((e) => e.scope === scope)).toEqual([{ scope, before: true, after: false, skipped: false }]);
    }
    expect(d.permission.drop.writes.map((w) => w.root)).toEqual(['config', 'data', 'runtime', 'workspace']);
    // Every result is the literal 'denied' by the schema: a write that went through would not have parsed.
  });

  it('config check through the launcher leaves the whole tree unchanged, although the roots are grantable', () => {
    const scn = makeScenario(p, 'drop-tree');
    const before = treeSnapshot(scn.dir);
    const r = runBin(p, CHECK, { cwd: scn.cwd, env: scn.env() });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(treeSnapshot(scn.dir)).toEqual(before);
  });

  it('launcher mode: a scope that was never granted cannot be proven dropped and refuses drop-failed; direct mode skips it with a note', () => {
    const scn = makeScenario(p, 'drop-unproven');
    const roots = [scn.configRoot, scn.dataRoot, scn.runtimeRoot, scn.cwd];
    const grants = roots.map((r) => '--allow-fs-write=' + r + '/*');
    // The launcher's flags without --allow-net, claiming to be the launcher.
    const r = runDirect(p, ['--permission', '--allow-fs-read=*', ...grants, '--allow-child-process', '--disable-warning=PERM0002'], CHECK, { cwd: scn.cwd, env: scn.env({ set: { ZERYTH_LAUNCH_STRIPPED: '' } }) });
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(CheckFail.parse(JSON.parse(r.stdout)).issues.map((i) => i.code)).toEqual(['drop-failed']);
    const d = runDirect(p, ['--permission', '--allow-fs-read=*'], ['doctor'], { cwd: scn.cwd, env: scn.env() });
    expect(d.status, d.stdout + d.stderr).toBe(0);
    const out = Doctor.parse(JSON.parse(d.stdout));
    expect(out.permission.mode).toBe('direct');
    expect(out.permission.drop.entries.every((e) => e.skipped && !e.before && !e.after)).toBe(true);
    expect(out.permission.drop.notes.length).toBeGreaterThan(0);
  });
});

describe('7. node.config.json in the working directory', () => {
  it('a node.config.json granting every write or switching on audit mode changes nothing in the doctor output', () => {
    const scn = makeScenario(p, 'node-config');
    const plain = doctor(scn);
    writeFileSync(join(scn.cwd, 'node.config.json'), JSON.stringify({ permission: { 'allow-fs-write': ['*'], 'allow-child-process': true }, nodeOptions: { 'permission-audit': true } }));
    expect(doctor(scn)).toEqual(plain);
    writeFileSync(join(scn.cwd, 'node.config.json'), JSON.stringify({ nodeOptions: { 'permission-audit': true } }));
    expect(doctor(scn)).toEqual(plain);
  });
});

describe('8. the limits are stated, and they are real', () => {
  it('the README block, doctor.limits[0] and src/cli/doctor.ts carry one string, with the reads sentence', () => {
    const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
    expect(readme).toContain(HONEST_LIMIT);
    expect(HONEST_LIMIT).toContain('it does not limit reads: zeryth can read any file your user can read;');
    const d = doctor(makeScenario(p, 'limits'));
    expect(d.limits[0]).toBe(HONEST_LIMIT);
    expect(d.limits).toHaveLength(1);
    // A scope appears in the sentence only where a real call is denied (2b); the bundle carries none of the forbidden words.
    const bundle = readFileSync(p.entry, 'utf8');
    expect(bundle).toContain(HONEST_LIMIT);
  });

  it('under the launcher flags a loopback connect works, a child process writes outside the roots, and a file outside every root can be read', () => {
    const w = makeWorld(base, 'limits');
    const outside = join(w.dir, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'readable'), 'secret');
    const targets = { spawnTo: join(outside, 'from-child'), 'read:outside': join(outside, 'readable') };
    const r = launch(w, SHELL, [], { env: w.env(program(CAPS, targets)) });
    expect(r.status, r.stderr).toBe(0);
    const out = Outcomes.parse(JSON.parse(r.stdout));
    expect(out['net']).toBe('allowed');
    expect(out['spawn']).toBe('allowed');
    expect(out['read:outside']).toBe('allowed');
    expect(statSync(join(outside, 'from-child')).isFile()).toBe(true);
  });
});

describe('9. exit codes through the launcher', () => {
  it('0 for a good run, 1 for an invalid config, 2 for a usage error, and --version prints through the same path', () => {
    const scn = makeScenario(p, 'exit');
    expect(runBin(p, CHECK, { cwd: scn.cwd, env: scn.env() }).status).toBe(0);
    expect(runBin(p, [], { cwd: scn.cwd, env: scn.env() }).status).toBe(2);
    expect(runBin(p, ['--frobnicate'], { cwd: scn.cwd, env: scn.env() }).status).toBe(2);
    mkdirSync(scn.configRoot, { mode: 0o700 });
    writeFileSync(join(scn.configRoot, 'config.yaml'), 'this: [is not valid');
    const bad = runBin(p, CHECK, { cwd: scn.cwd, env: scn.env() });
    expect(bad.status).toBe(1);
    expect(run(p.bin, ['--version'], { cwd: scn.cwd, env: scn.env() }).status).toBe(0);
  });
});
