// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// L-4, the launcher's environment scrub and the JS side of it (P1-02). The launcher removes every NODE_*, OPENSSL_*,
// SSL_CERT_* and PI_TUI_* variable and a few fixed names, and says which (names only) in ZERYTH_LAUNCH_STRIPPED; the
// bundle refuses a reserved name that is still there. Two kinds of run: a stub installation around the real bin/zeryth (it
// reports what reached node: names, flags, argv), and the packed binary through the npm .bin link (`doctor` and
// `config check` show the markers and refusals the user would see).
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EXEMPT_HELP, EXEMPT_VERSION } from '../../src/cli/run.ts';
import { ENV_STRIPPED_TABLE } from '../../src/cli/startup.ts';
import { FIXTURES, LAUNCHER, ROOT, type Shell, availableShells, launch, makeWorld, program } from '../support/launcher-harness.ts';
import {
  CheckFail,
  CheckOk,
  type Packed,
  type Run,
  installPacked,
  makeScenario,
  removePacked,
  runBin,
  runBinWithUmask,
  runDirect,
  treeSnapshot,
} from '../support/packed-binary.ts';

const Report = z.strictObject({
  cwd: z.string(),
  pid: z.number(),
  argv: z.array(z.string()),
  execArgv: z.array(z.string()),
  envNames: z.array(z.string()),
  stripped: z.string().optional(),
  umask: z.string(),
});

const Doctor = z.looseObject({
  ok: z.literal(true),
  launcher: z.strictObject({ stripped: z.array(z.string()), others: z.number() }),
  markers: z.array(z.strictObject({ id: z.string(), level: z.literal('red'), message: z.string() })),
});

/** The twenty-seven names the launcher must remove (the design's list); the source table must be exactly this. */
const C_L1 = [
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
const REFUSED = ['NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_USE_ENV_PROXY'] as const;
const CHECK = ['config', 'check'];
const MODES = join(FIXTURES, 'modes.ts');
const CANARY = join(FIXTURES, 'canary-writer.ts');
const CANARY_SH = join(FIXTURES, 'canary-writer.sh');

let base = '';
let p: Packed;

beforeAll(() => {
  mkdirSync(join(ROOT, '.tmp'), { recursive: true });
  base = realpathSync(mkdtempSync(join(ROOT, '.tmp', 'zeryth-env-')));
  p = installPacked();
});

afterAll(() => {
  removePacked(p);
  rmSync(base, { recursive: true, force: true });
});

function report(stdout: string): z.output<typeof Report> {
  return Report.parse(JSON.parse(stdout));
}

function strippedList(r: z.output<typeof Report>): string[] {
  return r.stripped === undefined || r.stripped === '' ? [] : r.stripped.split(',');
}

const [FIRST_SHELL] = availableShells();
if (FIRST_SHELL === undefined) throw new Error('no shell to run the launcher with');
const SHELL: Shell = FIRST_SHELL;

describe('L-4 env scrub: the stub installation', () => {
  it('the table in the source is exactly the design list (27 names)', () => {
    expect([...ENV_STRIPPED_TABLE]).toEqual([...C_L1]);
    expect(C_L1).toHaveLength(27);
  });

  // 1
  it('1. every name with a hostile value: none reaches node, and each is named in ZERYTH_LAUNCH_STRIPPED', () => {
    const w = makeWorld(base, 'env1');
    for (const name of C_L1) {
      const r = launch(w, SHELL, ['x'], { env: w.env({ [name]: 'canary-' + name + ' --require /nonexistent' }) });
      expect(r.status, name + ': ' + r.stderr).toBe(0);
      const rep = report(r.stdout);
      expect(rep.envNames, name).not.toContain(name);
      expect(strippedList(rep), name).toEqual([name]);
      expect(r.stdout + r.stderr, name).not.toContain('canary-');
    }
    // All together: the same set, each once.
    const all = Object.fromEntries(C_L1.map((n) => [n, 'v']));
    const r = launch(w, SHELL, ['x'], { env: w.env(all) });
    const rep = report(r.stdout);
    expect(strippedList(rep).sort()).toEqual([...C_L1].sort());
    expect(rep.envNames.filter((n) => /^(NODE_|OPENSSL_|SSL_CERT_|PI_TUI_|PI_PROGRAM_STATUS$)/.test(n))).toEqual([]);
  });

  it('1. through the packed binary, `doctor` lists the table names and the markers say removed (not "ignored" for the unrefused names)', () => {
    const scn = makeScenario(p, 'doctor-names');
    const set = Object.fromEntries(C_L1.filter((n) => !(REFUSED as readonly string[]).includes(n)).map((n) => [n, 'canary-value-' + n]));
    const r = runBin(p, ['doctor'], { cwd: scn.cwd, env: scn.env({ set }) });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout + r.stderr).not.toContain('canary-value');
    const d = Doctor.parse(JSON.parse(r.stdout));
    expect(d.launcher.stripped.sort()).toEqual(Object.keys(set).sort());
    expect(d.launcher.others).toBe(0);
    const ignored = ['NODE_EXTRA_CA_CERTS', 'NODE_USE_SYSTEM_CA', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];
    for (const name of Object.keys(set)) {
      const m = d.markers.filter((x) => x.message.startsWith(name + ' '));
      expect(m, name).toHaveLength(1);
      expect(m[0]?.id, name).toBe(ignored.includes(name) ? 'env-ignored' : 'env-stripped');
      if (ignored.includes(name)) expect(m[0]?.message, name).toContain('removed by the launcher');
      else expect(m[0]?.message, name).toContain('the launcher removed it');
    }
    expect(d.markers).toHaveLength(Object.keys(set).length);
  });

  // 2
  it('2. any other NODE_*, OPENSSL_*, SSL_CERT_* or PI_TUI_* name is stripped too, whatever its tail', () => {
    const w = makeWorld(base, 'env2');
    for (const name of ['NODE_ZZZ', 'OPENSSL_ZZZ', 'SSL_CERT_ZZZ', 'PI_TUI_ZZZ', 'NODE_foo', 'NODE_', 'NODE_0', 'PI_TUI_x_Y_9']) {
      const r = launch(w, SHELL, [], { env: w.env({ [name]: '1' }) });
      expect(r.status, name + ': ' + r.stderr).toBe(0);
      const rep = report(r.stdout);
      expect(rep.envNames, name).not.toContain(name);
      expect(strippedList(rep), name).toEqual([name]);
    }
    // Names that only resemble the prefixes stay.
    const keep = launch(w, SHELL, [], { env: w.env({ NODEX: '1', XNODE_A: '1', SSL_CERTX: '1', 'PI_TUIX': '1', MY_NODE_A: '1' }) });
    const rep = report(keep.stdout);
    expect(strippedList(rep)).toEqual([]);
    for (const n of ['NODEX', 'XNODE_A', 'SSL_CERTX', 'PI_TUIX', 'MY_NODE_A']) expect(rep.envNames).toContain(n);
  });

  // 3
  it('3. NODE_TLS_REJECT_UNAUTHORIZED and NODE_USE_ENV_PROXY, any value or empty: exit 1, env-refused, the value never printed', () => {
    for (const name of REFUSED) {
      for (const value of ['0', '1', '', 'canary-7f3a']) {
        const scn = makeScenario(p, 'refused');
        const r = runBin(p, CHECK, { cwd: scn.cwd, env: scn.env({ set: { [name]: value } }) });
        expect(r.status, name + '=' + value).toBe(1);
        const out = CheckFail.parse(JSON.parse(r.stdout));
        expect(out.issues.map((i) => i.code), name).toEqual(['env-refused']);
        expect(r.stdout + r.stderr).not.toContain('canary-7f3a');
      }
    }
  });

  // 4
  it('4. NODE_OPTIONS=--use-env-proxy through the launcher: stripped, exit 0, a marker, and the flag never reaches node', () => {
    const w = makeWorld(base, 'env4');
    const r = launch(w, SHELL, [], { env: w.env({ NODE_OPTIONS: '--use-env-proxy' }) });
    const rep = report(r.stdout);
    expect(rep.envNames).not.toContain('NODE_OPTIONS');
    expect(rep.execArgv.join(' ')).not.toContain('proxy');
    const scn = makeScenario(p, 'use-env-proxy');
    const packed = runBin(p, CHECK, { cwd: scn.cwd, env: scn.env({ set: { NODE_OPTIONS: '--use-env-proxy' } }) });
    expect(packed.status, packed.stdout + packed.stderr).toBe(0);
    const ok = CheckOk.parse(JSON.parse(packed.stdout));
    expect(ok.markers).toMatchObject([{ id: 'env-stripped', level: 'red' }]);
    expect(ok.markers[0]?.message).toContain('NODE_OPTIONS was set; the launcher removed it');
  });

  // 5
  it('5. a direct run that still has a reserved name refuses, naming only names from the table', () => {
    const cases: ReadonlyArray<readonly [Record<string, string>, readonly string[]]> = [
      [{ NODE_ZZZ: '1' }, []],
      [{ OPENSSL_CONF: '/nonexistent/x.cnf' }, ['OPENSSL_CONF']],
      [{ SSL_CERT_FILE: '/nonexistent/x.pem' }, ['SSL_CERT_FILE']],
      [{ PI_TUI_DEBUG: '1' }, ['PI_TUI_DEBUG']],
      [{ NODE_OPTIONS: '--use-env-proxy' }, ['NODE_OPTIONS']],
      [{ NODE_ZZZ: '1', NODE_PATH: '/x' }, ['NODE_PATH']],
    ];
    for (const [set, shown] of cases) {
      const scn = makeScenario(p, 'bypass');
      const r = runDirect(p, ['--permission', '--allow-fs-read=*'], CHECK, { cwd: scn.cwd, env: scn.env({ set }) });
      expect(r.status, JSON.stringify(set) + r.stdout).toBe(1);
      const out = CheckFail.parse(JSON.parse(r.stdout));
      const bypass = out.issues.filter((i) => i.code === 'launcher-bypassed');
      expect(bypass, JSON.stringify(set)).toHaveLength(1);
      for (const name of shown) expect(bypass[0]?.message).toContain(name);
      if (!('NODE_OPTIONS' in set)) expect(r.stdout).not.toContain('NODE_OPTIONS');
      expect(r.stdout).not.toContain('NODE_ZZZ');
    }
  });

  // 6
  it('6. NODE_FOO-BAR=1: the launcher ends in its fixed message, or the shell never passes the name on; no shell error text, no trace', () => {
    const FIXED = 'zeryth: refusing to start: an environment variable with a reserved prefix cannot be stripped\n';
    const outcomes: string[] = [];
    for (const shell of availableShells()) {
      const w = makeWorld(base, 'env6');
      const r = launch(w, shell, ['x'], { env: w.env({ 'NODE_FOO-BAR': '1' }) });
      if (r.status === 1) {
        expect(r.stderr, shell.name).toBe(FIXED);
        expect(r.stdout, shell.name).toBe('');
        outcomes.push(shell.name + ': refused');
      } else {
        // dash drops a variable whose name is not an identifier before any script line runs: it never reaches env or node.
        expect(r.status, shell.name + ': ' + r.stderr).toBe(0);
        expect(r.stderr, shell.name).toBe('');
        expect(report(r.stdout).envNames, shell.name).not.toContain('NODE_FOO-BAR');
        outcomes.push(shell.name + ': dropped by the shell');
      }
    }
    expect(outcomes.length).toBeGreaterThan(0);
  });

  it('6. a value with a newline that forges a well-formed reserved line: exit 0, one extra strip, nothing forged reaches node', () => {
    for (const shell of availableShells()) {
      const w = makeWorld(base, 'env6b');
      const r = launch(w, shell, ['x'], { env: w.env({ X: '1\nNODE_OPTIONS=--forged' }) });
      expect(r.status, shell.name + ': ' + r.stderr).toBe(0);
      const rep = report(r.stdout);
      expect(strippedList(rep), shell.name).toEqual(['NODE_OPTIONS']);
      expect(rep.envNames, shell.name).toContain('X');
    }
  });

  // 6b
  it('6b. a reserved prefix with no =, or a malformed name, inside a value: a fixed refusal that echoes nothing; a well-formed forged name is only an extra strip', () => {
    const FIXED = 'zeryth: refusing to start: an environment variable with a reserved prefix cannot be stripped\n';
    const bad = ['1\nNODE_X', '1\nNODE_FOO-BAR=1', '1\nNODE_A B=1', '1\nNODE_$HOME=1', '1\nNODE_*=1', '1\nOPENSSL_', '1\nSSL_CERT_x y', '1\nPI_TUI_ZZ;id=1', '1\nNODE_é=1'];
    for (const shell of availableShells()) {
      for (const value of bad) {
        const w = makeWorld(base, 'env6c');
        const r = launch(w, shell, ['x'], { env: w.env({ X: value }) });
        expect(r.status, shell.name + ' ' + JSON.stringify(value)).toBe(1);
        expect(r.stderr, shell.name + ' ' + JSON.stringify(value)).toBe(FIXED);
        expect(r.stdout).toBe('');
      }
      const w = makeWorld(base, 'env6d');
      const ok = launch(w, shell, ['x'], { env: w.env({ X: '1\nNODE_FORGED_OK=1\nPI_TUI_ALSO_OK=2' }) });
      expect(ok.status, shell.name + ': ' + ok.stderr).toBe(0);
      expect(strippedList(report(ok.stdout)).sort(), shell.name).toEqual(['NODE_FORGED_OK', 'PI_TUI_ALSO_OK']);
    }
  });

  it('6b. 300 stripped names work (exit 0); the bundle reports a count of 300 and echoes none of them', () => {
    const w = makeWorld(base, 'env6e');
    const many = Object.fromEntries(Array.from({ length: 300 }, (_, i) => ['NODE_V' + String(i).padStart(3, '0'), 'x']));
    const r = launch(w, SHELL, ['x'], { env: w.env(many) });
    expect(r.status, r.stderr).toBe(0);
    expect(strippedList(report(r.stdout))).toHaveLength(300);
    const scn = makeScenario(p, 'env300');
    const packed = runBin(p, CHECK, { cwd: scn.cwd, env: scn.env({ set: many }) });
    expect(packed.status, packed.stdout + packed.stderr).toBe(0);
    const ok = CheckOk.parse(JSON.parse(packed.stdout));
    expect(ok.markers).toHaveLength(1);
    expect(ok.markers[0]?.message.startsWith('300 other environment variable(s) with a reserved prefix were set')).toBe(true);
    expect(packed.stdout + packed.stderr).not.toContain('NODE_V');
  });

  // 7
  it('7. a ZERYTH_LAUNCH_STRIPPED exported by the caller is replaced, also when the launcher stripped nothing', () => {
    const w = makeWorld(base, 'env7');
    const r = launch(w, SHELL, ['x'], { env: w.env({ ZERYTH_LAUNCH_STRIPPED: 'NODE_EVIL,NODE_OPTIONS' }) });
    expect(report(r.stdout).stripped).toBe('');
    const withOne = launch(w, SHELL, ['x'], { env: w.env({ ZERYTH_LAUNCH_STRIPPED: 'NODE_EVIL', NODE_PATH: '/x' }) });
    expect(report(withOne.stdout).stripped).toBe('NODE_PATH');
  });

  // 8
  it('8. IFS, CDPATH, ENV and BASH_ENV: no effect, no canary; CDPATH, ENV and BASH_ENV are recorded as removed', () => {
    for (const shell of availableShells()) {
      const w = makeWorld(base, 'env8');
      const canary = join(w.dir, 'canary-from-shell-startup');
      const r = launch(w, shell, ['x'], {
        env: w.env({ IFS: '/', CDPATH: w.dir + ':/', ENV: CANARY_SH, BASH_ENV: CANARY_SH, ZTEST_CANARY: canary }),
      });
      expect(r.status, shell.name + ': ' + r.stderr).toBe(0);
      expect(r.stderr, shell.name).toBe('');
      expect(existsSync(canary), shell.name).toBe(false);
      const rep = report(r.stdout);
      expect(rep.cwd, shell.name).toBe(w.cwd);
      expect(strippedList(rep).sort(), shell.name).toEqual(['BASH_ENV', 'CDPATH', 'ENV']);
      expect(rep.envNames, shell.name).not.toContain('BASH_ENV');
    }
    // Not vacuous: a plain non-interactive bash does read BASH_ENV, so the canary is a real one.
    const w = makeWorld(base, 'env8-control');
    const canary = join(w.dir, 'canary-control');
    const bash = availableShells().find((s) => s.name.startsWith('bash'));
    if (bash !== undefined) {
      // stdin is /dev/null: bash that finds a socket on stdin takes itself for a remote shell and does not read BASH_ENV.
      spawnSync(bash.argv[0] ?? 'bash', ['-c', 'true'], { env: { PATH: process.env['PATH'] ?? '', BASH_ENV: CANARY_SH, ZTEST_CANARY: canary }, stdio: 'ignore' });
      expect(existsSync(canary)).toBe(true);
    }
  });

  // 9
  it('9. the two named warnings are hidden; a planted SecurityWarning, with or without a code, stays; NODE_NO_WARNINGS changes nothing', () => {
    const w = makeWorld(base, 'env9');
    for (const noWarn of [undefined, '1']) {
      const r = launch(w, SHELL, [], { env: w.env({ ...program(MODES), ZTEST_MODE: 'warnings', ...(noWarn === undefined ? {} : { NODE_NO_WARNINGS: noWarn }) }) });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toContain('SecurityWarning: planted-without-code');
      expect(r.stderr).toContain('planted-with-code');
      expect(r.stderr).not.toContain('ExperimentalWarning');
      expect(r.stderr).not.toContain('PERM0002');
      const out = z.strictObject({ execArgv: z.array(z.string()), noWarnings: z.string().nullable() }).parse(JSON.parse(r.stdout));
      expect(out.noWarnings, 'NODE_NO_WARNINGS is stripped').toBeNull();
      expect(out.execArgv.filter((a) => a.startsWith('--disable-warning'))).toEqual(['--disable-warning=ExperimentalWarning', '--disable-warning=PERM0002']);
      expect(out.execArgv).not.toContain('--no-warnings');
    }
  });

  // 10
  it('10. umask: an inherited 000, 022 or 027 is 0077 from the launcher on, and the bundle reports 0077 both times', () => {
    for (const inherited of ['000', '022', '027']) {
      const scn = makeScenario(p, 'umask' + inherited);
      const r = runBinWithUmask(p, inherited, CHECK, { cwd: scn.cwd, env: scn.env() });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      const ok = CheckOk.parse(JSON.parse(r.stdout));
      expect(ok.umaskInherited, inherited).toBe('0077');
      expect(ok.umask, inherited).toBe('0077');
      const w = makeWorld(base, 'umask');
      const [cmd, ...pre] = SHELL.argv;
      const stub = spawnSync('sh', ['-c', 'umask "$1"; shift; exec "$@"', 'sh', inherited, cmd ?? 'sh', ...pre, w.launcher], { cwd: w.cwd, env: w.env(), encoding: 'utf8' });
      expect(report(stub.stdout).umask, inherited).toBe('0077');
    }
  });

  // 11
  it('11. a normal run prints nothing of its own and writes nothing', () => {
    const w = makeWorld(base, 'env11');
    const before = treeSnapshot(w.dir);
    const r = launch(w, SHELL, ['config', 'check']);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout.split('\n').filter(Boolean)).toHaveLength(1);
    expect(treeSnapshot(w.dir)).toEqual(before);
  });

  // 12
  it('12. --version still strips: NODE_OPTIONS=--require <canary> and an OPENSSL_CONF naming a missing provider do not reach node', () => {
    const w = makeWorld(base, 'env12');
    const canary = join(w.dir, 'canary-require');
    const conf = join(w.dir, 'bad-provider.cnf');
    writeFileSync(conf, ['nodejs_conf = oi', '[oi]', 'providers = ps', '[ps]', 'x = xs', '[xs]', 'module = /nonexistent/provider.so', 'activate = 1', ''].join('\n'));
    chmodSync(conf, 0o600);
    // Controls: the same values on a bare node do act (the canary appears; node aborts at start-up).
    const bare = spawnSync(process.execPath, ['-e', '0'], { env: { PATH: process.env['PATH'] ?? '', NODE_OPTIONS: '--require ' + CANARY, ZTEST_CANARY: canary }, encoding: 'utf8' });
    expect(bare.status, bare.stderr).toBe(0);
    expect(existsSync(canary), 'the canary is a real one').toBe(true);
    rmSync(canary);
    const bomb = spawnSync(process.execPath, ['-e', '0'], { env: { PATH: process.env['PATH'] ?? '', OPENSSL_CONF: conf }, encoding: 'utf8' });
    expect(bomb.status, 'the provider file is a real bomb: node aborts before any JS').not.toBe(0);
    // Through the launcher, the version shapes strip too.
    for (const shape of ['--version', '-V']) {
      const scn = makeScenario(p, 'exempt-strip');
      const r = runBin(p, [shape], { cwd: scn.cwd, env: scn.env({ set: { NODE_OPTIONS: '--require ' + CANARY, ZTEST_CANARY: canary, OPENSSL_CONF: conf } }) });
      expect(r.status, shape + ': ' + r.stderr).toBe(0);
      expect(r.stdout.startsWith('zeryth ')).toBe(true);
      expect(existsSync(canary), shape).toBe(false);
    }
    const stub = launch(w, SHELL, ['--version'], { env: w.env({ NODE_OPTIONS: '--require ' + CANARY, ZTEST_CANARY: canary, OPENSSL_CONF: conf }) });
    expect(stub.status, stub.stderr).toBe(0);
    expect(strippedList(report(stub.stdout)).sort()).toEqual(['NODE_OPTIONS', 'OPENSSL_CONF']);
    expect(existsSync(canary)).toBe(false);
  });

  it('12. the exempt list is one list: the fixture, the launcher and src/cli/run.ts say the same four shapes', () => {
    const fixture = z.strictObject({ shapes: z.array(z.array(z.string())) }).parse(JSON.parse(readFileSync(join(FIXTURES, 'exempt-argv.json'), 'utf8')));
    const wanted = fixture.shapes.map((s) => s.join(' '));
    expect(wanted).toEqual(['--version', '-V', '--help', '-h']);
    const text = readFileSync(LAUNCHER, 'utf8');
    const m = /exempt=0\nif \[ "\$#" -eq 1 \]; then\n {2}case \$1 in\n {4}([^)\n]+)\) exempt=1 ;;/.exec(text);
    expect(m, 'the launcher has its exempt list in one case line').not.toBeNull();
    const launcherList = (m?.[1] ?? '').split('|').map((x) => x.trim());
    expect(launcherList).toEqual(wanted);
    expect([...EXEMPT_VERSION, ...EXEMPT_HELP]).toEqual(wanted);
  });

  // 13
  it('13. every launcher refusal names the kind of directory, never the value: a distinctive value planted in each is not in the output', () => {
    const MARK = 'canary-7f3a';
    const shell = SHELL;
    const w = makeWorld(base, MARK);
    const refusals: Array<{ label: string; env: Record<string, string | undefined>; cwd?: string; text: string }> = [
      { label: 'config *', env: { XDG_CONFIG_HOME: join(w.dir, MARK + '*cfg') }, text: 'the config directory contains' },
      { label: 'data ,', env: { XDG_DATA_HOME: join(w.dir, MARK + ',data') }, text: 'the data directory contains' },
      { label: 'runtime relative', env: { XDG_RUNTIME_DIR: MARK + '/run' }, text: 'the runtime directory is not an absolute path' },
      { label: 'config dot segment', env: { XDG_CONFIG_HOME: w.dir + '/' + MARK + '/../x' }, text: 'the config directory is not an absolute path' },
      { label: 'HOME relative', env: { HOME: MARK + '-home', XDG_DATA_HOME: undefined }, text: 'the HOME directory is not an absolute path' },
      { label: 'HOME newline', env: { HOME: w.dir + '/' + MARK + '\nx', XDG_CONFIG_HOME: undefined }, text: 'the HOME directory contains' },
      { label: 'hostile name', env: { X: '1\nNODE_' + MARK + ' x=1' }, text: 'with a reserved prefix cannot be stripped' },
    ];
    for (const r of refusals) {
      const out = launch(w, shell, ['config', 'check'], { env: w.env(r.env) });
      expect(out.status, r.label).toBe(1);
      expect(out.stderr, r.label).toContain(r.text);
      expect(out.stdout + out.stderr, r.label).not.toContain(MARK);
      expect(out.stdout + out.stderr, r.label).not.toContain(w.dir);
    }
    // The working directory, the workspace rules and the install rule.
    mkdirSync(join(w.dir, MARK + '*cwd'));
    const cwdStar = launch(w, shell, ['config', 'check'], { cwd: join(w.dir, MARK + '*cwd') });
    expect(cwdStar.stderr).toContain('the working directory contains');
    expect(cwdStar.stdout + cwdStar.stderr).not.toContain(MARK);
    const home = launch(w, shell, ['config', 'check'], { cwd: w.home });
    expect(home.stderr).toContain('the working directory is not allowed here');
    expect(home.stdout + home.stderr).not.toContain(MARK);
    const inst = launch(w, shell, ['config', 'check'], { cwd: w.install });
    expect(inst.stderr).toContain('installed inside a directory it may write to');
    expect(inst.stdout + inst.stderr).not.toContain(MARK);
  });
});

describe('L-4 env: JS side, through the packed binary', () => {
  it('the launcher mode is on and ZERYTH_LAUNCH_STRIPPED from a direct caller only tightens: a direct run claiming the launcher is refused for its grants', () => {
    const scn = makeScenario(p, 'forged-stripped');
    const r: Run = runDirect(p, ['--permission', '--allow-fs-read=*'], CHECK, { cwd: scn.cwd, env: scn.env({ set: { ZERYTH_LAUNCH_STRIPPED: '' } }) });
    expect(r.status, r.stdout).toBe(1);
    const out = CheckFail.parse(JSON.parse(r.stdout));
    expect(out.issues.map((i) => i.code)).toContain('grant-mismatch');
  });
});
