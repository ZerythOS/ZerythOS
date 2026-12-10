// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// A-17a (P1-01): the config, data and runtime roots as the installed binary sees them, through `config check`:
// group/world-writable roots are refused, group/world-readable ones are marked, a root that is a file or owned by someone
// else is refused, a root that cannot be inspected is refused (fail closed), the runtime root never falls back to a
// shared directory, the umask is read back, and `config check` writes nothing. Every run goes through runChecked(): the
// scenario's whole tree (HOME, the XDG dirs, the cwd) is snapshotted before and after, so no run, refusals included,
// may create, chmod or touch anything (T-4).
// Not here (P1-03, the first writer): root creation and "created files 0600, dirs 0700".
import { chmodSync, lstatSync, mkdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  CheckFail,
  CheckOk,
  type MockProcess,
  type Packed,
  type Run,
  type Scenario,
  installPacked,
  makeScenario,
  runBin,
  runBinWithUmask,
  removePacked,
  runChecked,
  runConfined,
  runDirect,
  startMock,
  treeSnapshot,
} from '../support/packed-binary.ts';

let p: Packed;
let mock: MockProcess;
let mockUrl = '';

beforeAll(async () => {
  p = installPacked();
  ({ mock, url: mockUrl } = await startMock(p));
});

afterAll(async () => {
  try {
    if (mock.child.exitCode === null) {
      const last = await mock.stop();
      expect(last.errors).toEqual([]);
    }
  } finally {
    removePacked(p);
  }
});

const CHECK = ['config', 'check'];

/** `sh -c 'umask X; exec node --permission ... bundle config check'`: no launcher, so the bundle sees the inherited mask. */
function runWithUmask(umask: string, scn: Scenario): Run {
  return runBinWithUmask(p, umask, CHECK, { cwd: scn.cwd, env: scn.env() }, [process.execPath, '--permission', '--allow-fs-read=*', p.entry]);
}
type Which = 'config' | 'data' | 'runtime';

/** Make a root directory with exactly this mode (chmod, so the umask cannot change it). */
function makeRoot(path: string, mode: number): void {
  mkdirSync(path, { recursive: true });
  chmodSync(path, mode);
}

function rootPath(scn: Scenario, which: Which): string {
  return which === 'config' ? scn.configRoot : which === 'data' ? scn.dataRoot : scn.runtimeRoot;
}

function fail(r: Run): z.output<typeof CheckFail> {
  expect(r.status, r.stdout + r.stderr).toBe(1);
  expect(r.stderr).toBe('');
  return CheckFail.parse(JSON.parse(r.stdout));
}

function ok(r: Run): z.output<typeof CheckOk> {
  expect(r.status, r.stdout + r.stderr).toBe(0);
  expect(r.stderr).toBe('');
  return CheckOk.parse(JSON.parse(r.stdout));
}

/** The launcher refuses before node starts: exit 1, fixed text on stderr, nothing on stdout, and the tree is unchanged. */
function launcherRefusal(scn: Scenario, env: NodeJS.ProcessEnv, text: string): void {
  const before = treeSnapshot(scn.dir);
  const r = runBin(p, CHECK, { cwd: scn.cwd, env });
  expect(treeSnapshot(scn.dir)).toEqual(before);
  expect(r.status, r.stdout + r.stderr).toBe(1);
  expect(r.stdout).toBe('');
  expect(r.stderr).toContain(text);
}

/**
 * The bundle started with node directly under --permission with read access to everything (what the launcher passes) and no
 * write grant: the JS side of the same checks, which the launcher would otherwise answer first. The tree is unchanged.
 */
function direct(scn: Scenario, env: NodeJS.ProcessEnv = scn.env()): Run {
  const before = treeSnapshot(scn.dir);
  const r = runDirect(p, ['--permission', '--allow-fs-read=*'], CHECK, { cwd: scn.cwd, env });
  expect(treeSnapshot(scn.dir)).toEqual(before);
  return r;
}


describe('A-17a: root modes at the binary', () => {
  // 1
  describe('group/world-writable roots are refused (0777, 0770, 0775, 0702, 0720)', () => {
    for (const which of ['config', 'data', 'runtime'] as const) {
      for (const mode of [0o777, 0o775, 0o770, 0o702, 0o720]) {
        it(which + ' root at ' + mode.toString(8), () => {
          const scn = makeScenario(p, 'w-' + which + '-' + mode.toString(8));
          makeRoot(rootPath(scn, which), mode);
          const out = fail(runChecked(p, scn, CHECK));
          expect(out.issues).toHaveLength(1);
          expect(out.issues[0]).toMatchObject({ path: 'roots.' + which, code: 'root-writable' });
          const message = out.issues[0]?.message ?? '';
          expect(message).toContain(which + ' root is writable by group or others (mode 0' + mode.toString(8) + ')');
          // The message names the mode class, not a path or the value of any variable.
          expect(JSON.stringify(out)).not.toContain(scn.dir);
        });
      }
    }
  });

  // 2
  it('0755 data and config roots: exit 0, a red root-readable marker for that root only; 0700: no markers', () => {
    for (const which of ['config', 'data'] as const) {
      const scn = makeScenario(p, 'r-' + which);
      makeRoot(rootPath(scn, which), 0o755);
      const out = ok(runChecked(p, scn, CHECK));
      expect(out.markers).toHaveLength(1);
      expect(out.markers[0]).toMatchObject({ id: 'root-readable', level: 'red' });
      expect(out.markers[0]?.message.startsWith(which + ' root is readable by group or others (mode 0755)')).toBe(true);
    }
    const clean = makeScenario(p, 'r-clean');
    for (const which of ['config', 'data', 'runtime'] as const) makeRoot(rootPath(clean, which), 0o700);
    expect(ok(runChecked(p, clean, CHECK)).markers).toEqual([]);
    const runtime = makeScenario(p, 'r-runtime');
    makeRoot(runtime.runtimeRoot, 0o750);
    expect(ok(runChecked(p, runtime, CHECK)).markers).toMatchObject([{ id: 'root-readable' }]);
  });

  // 3
  it('a root that is a file is root-not-dir (all three)', () => {
    for (const which of ['config', 'data', 'runtime'] as const) {
      const scn = makeScenario(p, 'file-' + which);
      writeFileSync(rootPath(scn, which), 'not a directory');
      const out = fail(runChecked(p, scn, CHECK));
      expect(out.issues).toMatchObject([{ path: 'roots.' + which, code: 'root-not-dir' }]);
    }
  });

  it('a symlink to a 0777 directory is refused (stat follows it); a symlink to a 0700 directory is fine', () => {
    for (const which of ['config', 'data', 'runtime'] as const) {
      const bad = makeScenario(p, 'ln-bad-' + which);
      const wide = join(bad.dir, 'wide');
      makeRoot(wide, 0o777);
      symlinkSync(wide, rootPath(bad, which));
      expect(fail(runChecked(p, bad, CHECK)).issues).toMatchObject([{ path: 'roots.' + which, code: 'root-writable' }]);

      const good = makeScenario(p, 'ln-good-' + which);
      const tight = join(good.dir, 'tight');
      makeRoot(tight, 0o700);
      symlinkSync(tight, rootPath(good, which));
      expect(ok(runChecked(p, good, CHECK)).markers).toEqual([]);
    }
  });

  // 4
  it('XDG_RUNTIME_DIR unset: the runtime root is <data root>/run, source data-run, marker runtime-fallback, never /tmp', () => {
    const scn = makeScenario(p, 'fallback');
    const out = ok(runChecked(p, scn, CHECK, { env: scn.env({ unset: ['XDG_RUNTIME_DIR'] }) }));
    expect(out.runtimeSource).toBe('data-run');
    expect(out.runtimeRoot).toBe(join(out.dataRoot, 'run'));
    expect(out.runtimeRoot).toBe(scn.fallbackRuntimeRoot);
    expect(out.markers.map((m) => m.id)).toEqual(['runtime-fallback']);
    expect(out.markers[0]?.level).toBe('red');
    expect(out.runtimeRoot.startsWith('/tmp')).toBe(false);
    expect(out.runtimeRoot.startsWith(join(p.work, 'tmp'))).toBe(false);
    // Nothing was created for it.
    expect(() => lstatSync(scn.fallbackRuntimeRoot)).toThrow();
    // The same with an empty variable.
    const empty = ok(runChecked(p, scn, CHECK, { env: scn.env({ set: { XDG_RUNTIME_DIR: '' } }) }));
    expect(empty.runtimeSource).toBe('data-run');
  });

  it('an existing <data root>/run at 0777 is refused, at 0700 it is fine', () => {
    const bad = makeScenario(p, 'fallback-0777');
    makeRoot(bad.fallbackRuntimeRoot, 0o777);
    const env = (s: Scenario): NodeJS.ProcessEnv => s.env({ unset: ['XDG_RUNTIME_DIR'] });
    expect(fail(runChecked(p, bad, CHECK, { env: env(bad) })).issues).toMatchObject([{ path: 'roots.runtime', code: 'root-writable' }]);
    const good = makeScenario(p, 'fallback-0700');
    makeRoot(good.fallbackRuntimeRoot, 0o700);
    const out = ok(runChecked(p, good, CHECK, { env: env(good) }));
    expect(out.runtimeSource).toBe('data-run');
  });

  // 5
  it('XDG_RUNTIME_DIR set to a 0700 directory of the user: source xdg, the root is <dir>/zeryth, no fallback marker', () => {
    const scn = makeScenario(p, 'xdg-ok');
    const out = ok(runChecked(p, scn, CHECK));
    expect(out.runtimeSource).toBe('xdg');
    expect(out.runtimeRoot).toBe(join(scn.xdgRuntime, 'zeryth'));
    expect(out.markers).toEqual([]);
  });

  it('XDG_RUNTIME_DIR that is a 0755 dir, a sticky 1777 dir, a relative path or missing is refused, never a fallback', () => {
    const modes: Array<[string, number]> = [['0755', 0o755], ['0750', 0o750], ['0705', 0o705], ['1777', 0o1777]];
    for (const [name, mode] of modes) {
      const scn = makeScenario(p, 'xdg-' + name);
      chmodSync(scn.xdgRuntime, mode);
      const out = fail(runChecked(p, scn, CHECK));
      expect(out.issues, name).toMatchObject([{ path: 'roots.runtime', code: 'runtime-unsafe' }]);
      expect(out.issues[0]?.message).toContain('fix or unset XDG_RUNTIME_DIR');
      chmodSync(scn.xdgRuntime, 0o700);
    }
    // A relative path never reaches node: the launcher refuses it (the same text for the JS rule is in test/config/runtime-root.test.ts).
    const rel = makeScenario(p, 'xdg-rel');
    launcherRefusal(rel, rel.env({ set: { XDG_RUNTIME_DIR: 'rel/run' } }), 'the runtime directory is not an absolute path of plain names');
    const relDirect = fail(direct(rel, rel.env({ set: { XDG_RUNTIME_DIR: 'rel/run' } })));
    expect(relDirect.issues).toMatchObject([{ path: 'roots.runtime', code: 'root-invalid' }]);
    const missing = makeScenario(p, 'xdg-missing');
    const missOut = fail(runChecked(p, missing, CHECK, { env: missing.env({ set: { XDG_RUNTIME_DIR: join(missing.dir, 'nope') } }) }));
    expect(missOut.issues).toMatchObject([{ path: 'roots.runtime', code: 'runtime-unsafe' }]);
    // The base dir is accepted at 0700 but a 0777 root inside it is still refused (root rule, not base rule).
    const inner = makeScenario(p, 'xdg-inner');
    makeRoot(inner.runtimeRoot, 0o777);
    expect(fail(runChecked(p, inner, CHECK)).issues).toMatchObject([{ path: 'roots.runtime', code: 'root-writable' }]);
  });

  // 6
  it('config check creates nothing: <data>/run stays absent, and a refusal repairs nothing (T-4, L3)', () => {
    const scn = makeScenario(p, 'no-writes');
    const env = scn.env({ unset: ['XDG_RUNTIME_DIR'] });
    ok(runChecked(p, scn, CHECK, { env }));
    expect(() => lstatSync(scn.dataRoot)).toThrow();
    expect(() => lstatSync(scn.configRoot)).toThrow();
    makeRoot(scn.dataRoot, 0o777);
    fail(runChecked(p, scn, CHECK, { env }));
    expect(statSync(scn.dataRoot).mode & 0o7777).toBe(0o777);
    expect(() => lstatSync(scn.fallbackRuntimeRoot)).toThrow();
    // --version and --help touch nothing either.
    runChecked(p, scn, ['--version'], { env });
    runChecked(p, scn, ['--help'], { env });
  });

  // 7
  it('umask (T-7): the bundle sets 0077 whatever it inherits, and reports what it inherited (direct run: the launcher sets 0077 itself, see L-4)', () => {
    for (const inherited of ['000', '022', '027']) {
      const scn = makeScenario(p, 'umask-' + inherited);
      const before = treeSnapshot(scn.dir);
      const r = runWithUmask(inherited, scn);
      expect(treeSnapshot(scn.dir)).toEqual(before);
      const out = ok(r);
      expect(out.mode).toBe('direct');
      expect(out.umaskInherited).toBe('0' + inherited);
      expect(out.umask).toBe('0077');
    }
  });

  // 8
  describe('foreign owner (T-1): /root is a directory of uid 0 at 0700 that any uid can stat', () => {
    it('precondition: /root is a directory, uid 0, mode 0700; /tmp is uid 0, mode 1777 (fails, never skips)', () => {
      const root = statSync('/root');
      expect(root.isDirectory(), '/root must be a directory').toBe(true);
      expect(root.uid, '/root must be owned by uid 0').toBe(0);
      expect(root.mode & 0o7777, '/root must be mode 0700').toBe(0o700);
      const tmp = statSync('/tmp');
      expect(tmp.isDirectory(), '/tmp must be a directory').toBe(true);
      expect(tmp.uid, '/tmp must be owned by uid 0').toBe(0);
      expect(tmp.mode & 0o7777, '/tmp must be mode 1777').toBe(0o1777);
      expect(process.getuid?.(), 'the test must not run as uid 0').not.toBe(0);
    });

    for (const which of ['config', 'data', 'runtime'] as const) {
      it(which + ' root as a symlink to /root: root-owner (stat follows the link: uid 0, mode 0700, so only the owner branch refuses)', () => {
        const scn = makeScenario(p, 'root-owner-' + which);
        symlinkSync('/root', rootPath(scn, which));
        // The launcher cannot enter /root, so it refuses first; the JS rule that names the owner is shown on a direct run.
        launcherRefusal(scn, scn.env(), 'the ' + which + ' directory cannot be entered');
        const out = fail(direct(scn));
        expect(out.issues).toMatchObject([{ path: 'roots.' + which, code: 'root-owner' }]);
      });
    }

    it('XDG_RUNTIME_DIR=/tmp (root-owned 1777): runtime-unsafe; XDG_RUNTIME_DIR=/root cannot be entered: the launcher refuses, a direct run says root-unreadable', () => {
      const scn = makeScenario(p, 'xdg-foreign');
      const out = fail(runChecked(p, scn, CHECK, { env: scn.env({ set: { XDG_RUNTIME_DIR: '/tmp' } }) }));
      expect(out.issues).toMatchObject([{ path: 'roots.runtime', code: 'runtime-unsafe' }]);
      expect(out.issues[0]?.message).toContain('fix or unset XDG_RUNTIME_DIR');
      const root = makeScenario(p, 'xdg-root');
      launcherRefusal(root, root.env({ set: { XDG_RUNTIME_DIR: '/root' } }), 'the runtime directory cannot be entered');
      const directOut = fail(direct(root, root.env({ set: { XDG_RUNTIME_DIR: '/root' } })));
      expect(directOut.issues).toMatchObject([{ path: 'roots.runtime', code: 'root-unreadable' }]);
      expect(directOut.issues[0]?.message).toContain('EACCES');
    });
  });

  // 9
  it('fail closed (T-2): a data root under a parent at mode 000 is root-unreadable (EACCES), never "absent"', () => {
    expect(process.getuid?.(), 'the test must not run as uid 0 (mode 000 would not stop it)').not.toBe(0);
    const scn = makeScenario(p, 'parent-000');
    makeRoot(scn.dataRoot, 0o700);
    chmodSync(scn.xdgData, 0o000);
    try {
      // The launcher cannot enter the parent and refuses; a direct run fails closed with the errno, never "absent".
      launcherRefusal(scn, scn.env(), 'the data directory cannot be entered');
      const out = fail(direct(scn));
      expect(out.issues).toMatchObject([{ path: 'roots.data', code: 'root-unreadable' }]);
      expect(out.issues[0]?.message).toContain('EACCES');
    } finally {
      chmodSync(scn.xdgData, 0o700);
    }
  });

  // 10
  it('fail closed (T-2): a root that is a symlink loop is root-unreadable (ELOOP)', () => {
    for (const which of ['config', 'data', 'runtime'] as const) {
      const scn = makeScenario(p, 'loop-' + which);
      symlinkSync(rootPath(scn, which), rootPath(scn, which));
      const out = fail(runChecked(p, scn, CHECK));
      expect(out.issues, which).toMatchObject([{ path: 'roots.' + which, code: 'root-unreadable' }]);
      expect(out.issues[0]?.message).toContain('ELOOP');
    }
  });

  // 11
  describe('fail closed (T-2, T-9): the installed bundle under node --permission', () => {
    it('without read access to the data root: root-unreadable (ERR_ACCESS_DENIED), exit 1; with it, the same run is fine', () => {
      const scn = makeScenario(p, 'confined');
      makeRoot(scn.configRoot, 0o700);
      // Each root is resolved to a physical path first, which looks at its first existing ancestor: a confined run grants
      // that directory (the XDG directory) for each root, and the base of XDG_RUNTIME_DIR for the runtime root (T-9).
      const grants = ['--allow-fs-read=' + p.pkgDir, '--allow-fs-read=' + scn.xdgConfig, '--allow-fs-read=' + scn.xdgRuntime];
      const before = treeSnapshot(scn.dir);
      const denied = runConfined(p, grants, CHECK, { cwd: scn.cwd, env: scn.env() });
      expect(treeSnapshot(scn.dir)).toEqual(before);
      const out = fail(denied);
      expect(out.issues).toMatchObject([{ path: 'roots.data', code: 'root-unreadable' }]);
      expect(out.issues[0]?.message).toContain('ERR_ACCESS_DENIED');

      const granted = runConfined(p, [...grants, '--allow-fs-read=' + scn.xdgData], CHECK, { cwd: scn.cwd, env: scn.env() });
      expect(ok(granted).markers).toEqual([]);
    });

    it('T-9: granting only <XDG_RUNTIME_DIR>/zeryth and not the base is root-unreadable for the base', () => {
      const scn = makeScenario(p, 'confined-base');
      const grants = ['--allow-fs-read=' + p.pkgDir, '--allow-fs-read=' + scn.xdgConfig, '--allow-fs-read=' + scn.xdgData, '--allow-fs-read=' + scn.runtimeRoot];
      const out = fail(runConfined(p, grants, CHECK, { cwd: scn.cwd, env: scn.env() }));
      expect(out.issues).toMatchObject([{ path: 'roots.runtime', code: 'root-unreadable' }]);
      expect(out.issues[0]?.message).toContain('the runtime directory');
      expect(out.issues[0]?.message).toContain('ERR_ACCESS_DENIED');
    });

    it('with XDG_RUNTIME_DIR unset the runtime root is inside the data root grant', () => {
      const scn = makeScenario(p, 'confined-fallback');
      // Node grants a subtree only for a directory that exists when the process starts: for a path that does not exist yet
      // the grant covers that exact path and nothing under it (a launcher must create the roots first, or grant "<root>/*").
      makeRoot(scn.configRoot, 0o700);
      makeRoot(scn.dataRoot, 0o700);
      const grants = ['--allow-fs-read=' + p.pkgDir, '--allow-fs-read=' + scn.xdgConfig, '--allow-fs-read=' + scn.xdgData];
      const out = ok(runConfined(p, grants, CHECK, { cwd: scn.cwd, env: scn.env({ unset: ['XDG_RUNTIME_DIR'] }) }));
      expect(out.runtimeSource).toBe('data-run');
    });
  });

  // 12
  it('T11 for roots (T-3): a 0777 config root holding a malformed config.yaml gives exactly root-writable, no yaml issue', () => {
    const scn = makeScenario(p, 'malformed');
    makeRoot(scn.configRoot, 0o777);
    writeFileSync(join(scn.configRoot, 'config.yaml'), 'this: [is not\n  valid: yaml: at all\n');
    const out = fail(runChecked(p, scn, CHECK));
    expect(out.issues.map((i) => i.code)).toEqual(['root-writable']);
    // Control: the same file in a 0700 root IS parsed, and reported as yaml.
    chmodSync(scn.configRoot, 0o700);
    const parsed = fail(runChecked(p, scn, CHECK));
    expect(parsed.issues[0]?.code).toBe('yaml');
  });

  // 13
  it('the mock provider saw zero requests from the binary across this file', async () => {
    // Point the binary at the mock once, so "zero requests" is not vacuous for a config that names it.
    const scn = makeScenario(p, 'mock');
    makeRoot(scn.configRoot, 0o700);
    writeFileSync(join(scn.configRoot, 'config.yaml'), 'providers:\n  - id: mock\n    kind: anthropic-messages\n    baseURL: ' + mockUrl + '/v1\n');
    expect(ok(runChecked(p, scn, CHECK)).providers).toHaveLength(1);
    const report = await mock.report();
    expect(report.errors).toEqual([]);
    expect(report.seen.map((s) => s.path)).toEqual(['/probe']);
    expect(report.requests).toBe(1);
  });
});
