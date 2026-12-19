// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// `zeryth doctor` (src/cli/doctor.ts): its key set is pinned, so a later change adds a field on purpose and says so here.
// The packed binary shows the same document end to end in test/security/L-1-permission.e2e.ts.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { HONEST_LIMIT } from '../../src/cli/doctor.ts';
import { type CliContext, EXIT_FAIL, EXIT_OK, runCli } from '../../src/cli/run.ts';
import { NODE_FLOOR } from '../../src/cli/selfcheck.ts';
import { fakeProbeFs, fakeSelfcheck, launcherArgs, launcherSelfcheck, processEnv } from '../support/fake-permission.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function run(selfcheck: CliContext['selfcheck']): { code: number; out: string } {
  const out: string[] = [];
  const code = runCli({
    argv: ['doctor'],
    env: processEnv(),
    presentNames: [],
    umask: { inherited: 0o022, current: 0o077 },
    uid: process.getuid?.() ?? -1,
    io: { out: (t) => out.push(t), err: () => {} },
    version: { version: '1.2.3', paths: { license: '/p/L', trademarks: '/p/T', thirdParty: '/p/N' }, inlined: [] },
    isFile: () => true,
    selfcheck,
  });
  return { code, out: out.join('') };
}

describe('doctor: the pinned key set', () => {
  it('a launcher run: exactly these keys, at every level', () => {
    const { code, out } = run(launcherSelfcheck(processEnv(), { launchStripped: 'NODE_OPTIONS,NODE_ZZZ' }));
    expect(code, out).toBe(EXIT_OK);
    const Obj = z.record(z.string(), z.unknown());
    const doc = Obj.parse(JSON.parse(out));
    const keys = (o: unknown): string[] => Object.keys(Obj.parse(o)).sort();
    expect(keys(doc)).toEqual(['command', 'launcher', 'limits', 'markers', 'node', 'ok', 'paths', 'permission', 'version']);
    expect(keys(doc['node'])).toEqual(['floor', 'version']);
    expect(keys(doc['launcher'])).toEqual(['others', 'stripped']);
    expect(keys(doc['paths'])).toEqual(['config', 'data', 'install', 'runtime', 'workspace']);
    const permission = Obj.parse(doc['permission']);
    expect(keys(permission)).toEqual(['drop', 'has', 'launcher', 'mode', 'notes', 'probes', 'state']);
    expect(keys(permission['drop'])).toEqual(['entries', 'notes', 'writes']);
    expect(doc).toMatchObject({ ok: true, command: 'doctor', version: '1.2.3', node: { floor: NODE_FLOOR }, launcher: { stripped: ['NODE_OPTIONS'], others: 1 } });
    expect(permission).toMatchObject({ state: 'on', launcher: true, mode: 'launcher' });
    expect(doc['limits']).toEqual([HONEST_LIMIT]);
  });

  it('is plain ASCII JSON on one line, like config check', () => {
    const { out } = run(launcherSelfcheck(processEnv()));
    expect(out).toMatch(/^[\x20-\x7e]*\n$/);
    expect(out.split('\n').filter(Boolean)).toHaveLength(1);
  });

  it('a post-drop write that succeeds is a refusal: drop-failed, the probe removed, no document', () => {
    const args = launcherArgs(processEnv());
    const roots = args.filter((a) => a.startsWith('--allow-fs-write=')).map((a) => a.slice(17));
    const base = launcherSelfcheck(processEnv());
    let dropped = false;
    const probeFs = fakeProbeFs({ writeGrants: roots });
    const permission = {
      has: base.permission?.has.bind(base.permission) ?? (() => false),
      drop: (scope: string): void => {
        base.permission?.drop(scope);
        dropped = true;
      },
    };
    // The probe file system answers the start-up probes as the model would (denied outside the roots), and lets every create
    // through once the drop has happened: what a drop that took effect in has() only would look like.
    const r = run({
      ...base,
      permission,
      probeFs: {
        createExclusive: (p) => {
          if (!dropped) probeFs.createExclusive(p);
        },
        unlink: (p) => {
          probeFs.unlink(p);
        },
      },
    });
    expect(r.code).toBe(EXIT_FAIL);
    expect(r.out).toContain('"code":"drop-failed"');
    expect(JSON.parse(r.out)).toMatchObject({ ok: false, command: 'doctor' });
  });

  it('refused starts print the refusal as JSON on stdout, exit 1', () => {
    const r = run(fakeSelfcheck({ permission: undefined }));
    expect(r.code).toBe(EXIT_FAIL);
    expect(JSON.parse(r.out)).toMatchObject({ ok: false, command: 'doctor', issues: [{ code: 'permission-off' }] });
  });
});

describe('the honest limit', () => {
  it('is one line, names only what a real call proves, and carries the reads sentence', () => {
    expect(HONEST_LIMIT.split('\n')).toHaveLength(1);
    expect(HONEST_LIMIT).toContain('it does not limit reads: zeryth can read any file your user can read;');
    expect(HONEST_LIMIT).toContain('Until the netns job (A-12, P1-11) exists there is no egress proof.');
    expect(HONEST_LIMIT.startsWith('`--permission` blocks native addons, workers, WASI, the inspector and FFI, and blocks writes')).toBe(true);
  });

  it('the README block carries the same string', () => {
    expect(readFileSync(join(ROOT, 'README.md'), 'utf8')).toContain(HONEST_LIMIT);
  });

  it('none of the words the bundle scan forbids is in it', () => {
    for (const word of ['binding', '_linkedBinding', 'execve', 'dlopen', 'fetch', 'WebSocket', 'getBuiltinModule']) expect(HONEST_LIMIT).not.toContain(word);
  });
});
