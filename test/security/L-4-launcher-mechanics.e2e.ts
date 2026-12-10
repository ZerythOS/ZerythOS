// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// L-4, launcher mechanics (P1-02): exit codes, signals, pid, stdin, argv passthrough, symlinks, a directory with a space,
// a missing node or bundle, syntax in the shells that matter, the working directory in awkward shapes, and that the
// launcher writes nothing. Everything runs against a stub installation around the real bin/zeryth (the stub reports what
// reached it), under every shell in availableShells() (dash and `bash --posix` here).
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FIXTURES, LAUNCHER, ROOT, availableShells, launch, launchAsync, makeWorld, program } from '../support/launcher-harness.ts';
import { treeSnapshot } from '../support/packed-binary.ts';

const Report = z.strictObject({
  cwd: z.string(),
  pid: z.number(),
  argv: z.array(z.string()),
  execArgv: z.array(z.string()),
  envNames: z.array(z.string()),
  stripped: z.string().optional(),
  umask: z.string(),
});

let base = '';
const MODES = join(FIXTURES, 'modes.ts');

beforeAll(() => {
  mkdirSync(join(ROOT, '.tmp'), { recursive: true });
  base = realpathSync(mkdtempSync(join(ROOT, '.tmp', 'zeryth-mech-')));
});

afterAll(() => {
  // A test below makes a directory with mode 000.
  rmSync(base, { recursive: true, force: true });
});

function report(stdout: string): z.output<typeof Report> {
  return Report.parse(JSON.parse(stdout));
}

for (const shell of availableShells()) {
  describe('launcher mechanics under ' + shell.name, () => {
    it('1. exit code, stdin and stdout pass through, and the shell is replaced (the pid is the spawned one)', async () => {
      const w = makeWorld(base, 'mech1');
      const seven = launch(w, shell, [], { env: w.env({ ...program(MODES), ZTEST_MODE: 'exit7' }) });
      expect(seven.status).toBe(7);
      expect(seven.stderr).toBe('');
      const child = launchAsync(w, shell, [], { env: w.env({ ...program(MODES), ZTEST_MODE: 'echo' }) });
      let out = '';
      child.stdout?.on('data', (d: Buffer) => {
        out += d.toString('utf8');
      });
      child.stdin?.end('hello launcher');
      await new Promise<void>((done) => {
        child.on('close', () => {
          done();
        });
      });
      const got = z.strictObject({ pid: z.number(), ppid: z.number(), got: z.string() }).parse(JSON.parse(out));
      expect(got.got).toBe('HELLO LAUNCHER');
      expect(got.pid).toBe(child.pid);
    });

    it('2. argv passes through unchanged: spaces, glob characters, quotes, an empty string, --, a leading dash, a newline', () => {
      const w = makeWorld(base, 'mech2');
      const args = ['a b', '*', '?', '[x]', "it's", 'say "hi"', '', '--', '-x', 'two\nlines', '$HOME', '`id`', 'ü'];
      const r = launch(w, shell, args);
      expect(r.status, r.stderr).toBe(0);
      expect(report(r.stdout).argv).toEqual(args);
    });

    it('3. through an npm-style .bin symlink, a link to a link, a relative link, and an install directory with a space', () => {
      const w = makeWorld(base, 'mech3');
      const bin = join(w.dir, 'node_modules', '.bin');
      mkdirSync(bin, { recursive: true });
      symlinkSync(relative(bin, w.launcher), join(bin, 'zeryth'));
      symlinkSync('zeryth', join(bin, 'zeryth2'));
      symlinkSync(join(bin, 'zeryth2'), join(w.dir, 'absolute-link'));
      for (const path of [join(bin, 'zeryth'), join(bin, 'zeryth2'), join(w.dir, 'absolute-link')]) {
        const r = launch(w, shell, ['x'], { path });
        expect(r.status, path + ': ' + r.stderr).toBe(0);
        expect(report(r.stdout).argv).toEqual(['x']);
      }
      const spaced = makeWorld(base, 'mech 3 with space');
      const sbin = join(spaced.dir, 'node_modules', '.bin');
      mkdirSync(sbin, { recursive: true });
      symlinkSync(relative(sbin, spaced.launcher), join(sbin, 'zeryth'));
      const r = launch(spaced, shell, ['y'], { path: join(sbin, 'zeryth') });
      expect(r.status, r.stderr).toBe(0);
      expect(report(r.stdout).argv).toEqual(['y']);
    });

    it('4. a symlink loop ends in a message and a non-zero exit, not a hang', () => {
      const w = makeWorld(base, 'mech4');
      symlinkSync(join(w.dir, 'loop-b'), join(w.dir, 'loop-a'));
      symlinkSync(join(w.dir, 'loop-a'), join(w.dir, 'loop-b'));
      // The kernel refuses to exec a looping link itself, so the launcher's own loop guard is reached by handing the shell
      // the launcher's text with $0 naming the loop (what a link swapped in between exec and the readlink would look like).
      const [cmd, ...pre] = shell.argv;
      const r = spawnSync(cmd ?? 'sh', [...pre, '-c', readFileSync(LAUNCHER, 'utf8'), join(w.dir, 'loop-a')], { cwd: w.cwd, env: w.env(), encoding: 'utf8', timeout: 10_000 });
      expect(r.signal).toBeNull();
      expect(r.status).toBe(127);
      expect(r.stderr).toContain('too many levels of symbolic links in the launcher path');
    });

    it('5. SIGTERM and SIGINT reach node', async () => {
      for (const sig of ['SIGTERM', 'SIGINT'] as const) {
        const w = makeWorld(base, 'mech5');
        const child = launchAsync(w, shell, [], { env: w.env({ ...program(MODES), ZTEST_MODE: 'signal' }) });
        let out = '';
        const ready = new Promise<void>((done) => {
          child.stdout?.on('data', (d: Buffer) => {
            out += d.toString('utf8');
            if (out.includes('ready')) done();
          });
        });
        await ready;
        const closed = new Promise<number | null>((done) => {
          child.on('close', (code) => {
            done(code);
          });
        });
        child.kill(sig);
        expect(await closed, sig).toBe(0);
        expect(out, sig).toContain('got ' + sig);
      }
    });

    it('6. node missing from PATH: exit 127 and a message; dist/zeryth.mjs missing: a message', () => {
      const w = makeWorld(base, 'mech6');
      const noNode = launch(w, shell, [], { env: w.env({ PATH: join(w.dir, 'empty-path') }) });
      expect(noNode.status).toBe(127);
      expect(noNode.stderr).toContain('node was not found in PATH');
      unlinkSync(join(w.install, 'dist', 'zeryth.mjs'));
      const noDist = launch(w, shell, []);
      expect(noDist.status).toBe(127);
      expect(noDist.stderr).toContain('dist/zeryth.mjs is missing');
    });

    it('8. the one-argument shapes work from HOME; a real command from HOME is refused', () => {
      const w = makeWorld(base, 'mech8');
      for (const shape of ['--version', '-V', '--help', '-h']) {
        const r = launch(w, shell, [shape], { cwd: w.home });
        expect(r.status, shape + ': ' + r.stderr).toBe(0);
        const rep = report(r.stdout);
        expect(rep.argv).toEqual([shape]);
        // No write grant at all for these shapes.
        expect(rep.execArgv.filter((a) => a.startsWith('--allow-fs-write'))).toEqual([]);
      }
      const refused = launch(w, shell, ['config', 'check'], { cwd: w.home });
      expect(refused.status).toBe(1);
      expect(refused.stdout).toBe('');
      expect(refused.stderr).toContain('refusing to start');
    });

    it('9. the launcher writes nothing: not a root, not a file, not a mode or an mtime', () => {
      const w = makeWorld(base, 'mech9');
      const before = treeSnapshot(w.dir);
      for (const args of [[], ['--version'], ['config', 'check']]) {
        const r = launch(w, shell, args);
        expect(r.status, r.stderr).toBe(0);
        expect(r.stderr).toBe('');
      }
      expect(treeSnapshot(w.dir)).toEqual(before);
    });

    it('10. a working directory with a trailing newline, an embedded newline, a * or a comma is refused (the trailing newline is the one a plain $(pwd -P) would miss)', () => {
      const w = makeWorld(base, 'mech10');
      for (const name of ['trailing\n', 'mid\ndle', 'st*r', 'co,mma']) {
        const cwd = join(w.dir, name);
        mkdirSync(cwd);
        const r = launch(w, shell, ['config', 'check'], { cwd });
        expect(r.status, JSON.stringify(name)).toBe(1);
        expect(r.stdout, JSON.stringify(name)).toBe('');
        expect(r.stderr, JSON.stringify(name)).toContain('the working directory contains a *, a comma or a newline');
        expect(r.stderr, JSON.stringify(name)).not.toContain(name.slice(0, 3) + name.slice(3));
      }
    });

    it('11. the stub sees the physical cwd; an ancestor without the search bit refuses; HOME unset, empty or relative refuses unless the XDG variables are set', () => {
      const w = makeWorld(base, 'mech11');
      // The caller's cwd is a symlink: the stub's process.cwd() is the physical directory.
      const real = join(w.dir, 'real-cwd');
      mkdirSync(real);
      symlinkSync(real, join(w.dir, 'link-cwd'));
      const viaLink = launch(w, shell, ['x'], { cwd: join(w.dir, 'link-cwd') });
      expect(viaLink.status, viaLink.stderr).toBe(0);
      expect(report(viaLink.stdout).cwd).toBe(real);
      // A directory in the way that cannot be entered: cd -P fails and the launcher refuses.
      const closed = join(w.dir, 'closed');
      mkdirSync(join(closed, 'sub'), { recursive: true });
      chmodSync(closed, 0o000);
      try {
        const r = launch(w, shell, ['x'], { env: w.env({ XDG_CONFIG_HOME: join(closed, 'sub') }) });
        expect(r.status, r.stderr).toBe(1);
        expect(r.stderr).toContain('the config directory cannot be entered');
      } finally {
        chmodSync(closed, 0o700);
      }
      // HOME: unset, empty or relative refuses when an XDG directory is not set, and is not needed when all are set.
      for (const home of [undefined, '', 'relative/home']) {
        const needs = launch(w, shell, ['x'], { env: w.env({ HOME: home, XDG_DATA_HOME: undefined }) });
        expect(needs.status, String(home)).toBe(1);
        expect(needs.stderr, String(home)).toContain('the HOME directory is not an absolute path of plain names');
        const needsConfig = launch(w, shell, ['x'], { env: w.env({ HOME: home, XDG_CONFIG_HOME: undefined }) });
        expect(needsConfig.status, String(home)).toBe(1);
        const fine = launch(w, shell, ['x'], { env: w.env({ HOME: home }) });
        expect(fine.status, String(home) + ': ' + fine.stderr).toBe(0);
      }
    });
  });
}

describe('7. syntax', () => {
  it('dash -n and bash --posix -n accept the launcher', () => {
    const shells: ReadonlyArray<readonly string[]> = [
      ['dash', '-n'],
      ['bash', '--posix', '-n'],
    ];
    let ran = 0;
    for (const [cmd, ...args] of shells) {
      if (cmd === undefined) continue;
      if (spawnSync('sh', ['-c', 'command -v "$1" >/dev/null', 'sh', cmd]).status !== 0) continue;
      const r = spawnSync(cmd, [...args, LAUNCHER], { encoding: 'utf8' });
      expect(r.status, cmd + ': ' + r.stderr).toBe(0);
      ran += 1;
    }
    expect(ran).toBeGreaterThan(0);
    const text = readFileSync(LAUNCHER, 'utf8');
    expect(text.startsWith('#!/bin/sh\n')).toBe(true);
    expect(text).toContain('SPDX-License-Identifier: AGPL-3.0-or-later');
  });
});
