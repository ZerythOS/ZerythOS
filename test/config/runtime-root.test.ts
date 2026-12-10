// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Unit tests for the data and runtime roots and the root inspection: pure logic, and the foreign-owner branch which the
// binary can only reach through /root (test/security/A-17a-root-modes.e2e.ts has the binary cases).
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { resolveRoots } from '../../src/cli/selfcheck.ts';
import { type RootFs, type RootStat, inspectRoots } from '../../src/cli/startup.ts';
import { type ConfigEnv, type PhysicalFs, resolveConfigRoot, resolveDataRoot, resolveRuntimeRoot } from '../../src/config/index.ts';
import { identityPathFs } from '../support/fake-permission.ts';

const UID = 1000;

/** Resolve the roots of `env` to physical paths (every path its own physical path), then inspect them: the order startup uses. */
function inspectEnv(env: ConfigEnv, fs: RootFs, uid: number): ReturnType<typeof inspectRoots> {
  const resolved = resolveRoots(env, { pathFs: identityPathFs, cwd: '/fake/workspace', install: '/fake/install' });
  if (!resolved.ok) return { ok: false, issues: resolved.issues };
  return inspectRoots(resolved.roots, fs, uid);
}

describe('resolveDataRoot', () => {
  it('uses $XDG_DATA_HOME/zeryth when set', () => {
    expect(resolveDataRoot({ XDG_DATA_HOME: '/x/data', HOME: '/h' })).toEqual({ ok: true, root: '/x/data/zeryth' });
  });
  it('falls back to ~/.local/share/zeryth when unset or empty', () => {
    expect(resolveDataRoot({ HOME: '/h' })).toEqual({ ok: true, root: '/h/.local/share/zeryth' });
    expect(resolveDataRoot({ HOME: '/h', XDG_DATA_HOME: '' })).toEqual({ ok: true, root: '/h/.local/share/zeryth' });
  });
  it('refuses a relative or NUL variable and a missing HOME instead of guessing', () => {
    expect(resolveDataRoot({ XDG_DATA_HOME: 'rel', HOME: '/h' }).ok).toBe(false);
    expect(resolveDataRoot({ XDG_DATA_HOME: '/a\0b', HOME: '/h' }).ok).toBe(false);
    expect(resolveDataRoot({ XDG_DATA_HOME: '~/x', HOME: '/h' }).ok).toBe(false);
    expect(resolveDataRoot({ HOME: 'rel' }).ok).toBe(false);
    expect(resolveDataRoot({ HOME: '/h\0' }).ok).toBe(false);
    expect(resolveDataRoot({}).ok).toBe(false);
  });
});

describe('resolveRuntimeRoot', () => {
  it('unset or empty XDG_RUNTIME_DIR: <data root>/run, source data-run', () => {
    expect(resolveRuntimeRoot({ HOME: '/h' })).toEqual({ ok: true, root: '/h/.local/share/zeryth/run', source: 'data-run', base: undefined });
    expect(resolveRuntimeRoot({ HOME: '/h', XDG_RUNTIME_DIR: '', XDG_DATA_HOME: '/d' })).toEqual({ ok: true, root: '/d/zeryth/run', source: 'data-run', base: undefined });
  });
  it('set: <xdg>/zeryth, source xdg, and the base dir is reported for its own check', () => {
    expect(resolveRuntimeRoot({ XDG_RUNTIME_DIR: '/run/user/1000', HOME: '/h' })).toEqual({ ok: true, root: '/run/user/1000/zeryth', source: 'xdg', base: '/run/user/1000' });
  });
  it('a relative, NUL or ~ XDG_RUNTIME_DIR is an error, never a fallback', () => {
    for (const bad of ['rel/dir', '~', '~/run', './x', '/a\0b']) {
      const r = resolveRuntimeRoot({ XDG_RUNTIME_DIR: bad, HOME: '/h' });
      expect(r, bad).toMatchObject({ ok: false, variable: 'XDG_RUNTIME_DIR' });
    }
  });
  it('no XDG_RUNTIME_DIR and no data root: an error naming no variable', () => {
    expect(resolveRuntimeRoot({})).toMatchObject({ ok: false, variable: undefined });
  });

  it('property: never a path under /tmp when no input is under /tmp', () => {
    const abs = fc
      .array(fc.stringMatching(/^[a-z0-9]{1,8}$/), { minLength: 1, maxLength: 4 })
      .map((parts) => '/' + parts.join('/'))
      .filter((p) => p !== '/tmp' && !p.startsWith('/tmp/'));
    const maybe = fc.option(abs, { nil: undefined });
    fc.assert(
      fc.property(abs, maybe, maybe, maybe, (home, config, data, runtime) => {
        const r = resolveRuntimeRoot({ HOME: home, XDG_CONFIG_HOME: config, XDG_DATA_HOME: data, XDG_RUNTIME_DIR: runtime });
        expect(r.ok).toBe(true);
        if (r.ok) {
          expect(r.root === '/tmp' || r.root.startsWith('/tmp/')).toBe(false);
          expect(r.root.endsWith(r.source === 'xdg' ? '/zeryth' : '/zeryth/run')).toBe(true);
        }
      }),
    );
  });
});

interface FakeFs extends RootFs {
  readonly statted: string[];
  readonly mkdir: ReturnType<typeof vi.fn>;
  readonly chmod: ReturnType<typeof vi.fn>;
}

function fakeFs(table: Record<string, RootStat>): FakeFs {
  const statted: string[] = [];
  return {
    statted,
    mkdir: vi.fn(),
    chmod: vi.fn(),
    stat(path) {
      statted.push(path);
      return table[path] ?? { kind: 'missing' };
    },
  };
}

const dir = (mode: number, uid = UID): RootStat => ({ kind: 'ok', isDirectory: true, uid, mode: 0o040000 | mode });

// Config, data and runtime roots, with XDG_RUNTIME_DIR unset (runtime = <data>/run) or set (runtime = /r/zeryth).
const ENV_FALLBACK = { HOME: '/h', XDG_CONFIG_HOME: '/c', XDG_DATA_HOME: '/d' };
const ENV_XDG = { ...ENV_FALLBACK, XDG_RUNTIME_DIR: '/r' };
const PATHS = { config: '/c/zeryth', data: '/d/zeryth', runtime: '/d/zeryth/run', runtimeXdg: '/r/zeryth', base: '/r' };

describe('inspectRoots', () => {
  it('property: every mode 0..0o777 on every root: refuse iff mode & 0o022; marker iff not refused and mode & 0o044', () => {
    const roots = [
      ['config', PATHS.config, ENV_FALLBACK],
      ['data', PATHS.data, ENV_FALLBACK],
      ['runtime', PATHS.runtime, ENV_FALLBACK],
      ['runtime', PATHS.runtimeXdg, ENV_XDG],
    ] as const;
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 0o777 }), (mode) => {
        for (const [which, path, env] of roots) {
          const table: Record<string, RootStat> = { [path]: dir(mode) };
          if (env === ENV_XDG) table[PATHS.base] = dir(0o700);
          const r = inspectEnv(env, fakeFs(table), UID);
          const refuse = (mode & 0o022) !== 0;
          if (refuse) {
            expect(r.ok).toBe(false);
            if (!r.ok) expect(r.issues).toMatchObject([{ path: 'roots.' + which, code: 'root-writable' }]);
          } else {
            expect(r.ok).toBe(true);
            if (r.ok) {
              const rootMarkers = r.markers.filter((m) => m.id === 'root-readable');
              expect(rootMarkers).toHaveLength((mode & 0o044) !== 0 ? 1 : 0);
              if (rootMarkers[0] !== undefined) expect(rootMarkers[0].message.startsWith(which + ' root')).toBe(true);
            }
          }
        }
      }),
    );
  });

  it('a clean 0700 set: ok, only the runtime-fallback marker', () => {
    const fs = fakeFs({ [PATHS.config]: dir(0o700), [PATHS.data]: dir(0o700), [PATHS.runtime]: dir(0o700) });
    const r = inspectEnv(ENV_FALLBACK, fs, UID);
    expect(r).toEqual({
      ok: true,
      runtimeSource: 'data-run',
      markers: [{ id: 'runtime-fallback', level: 'red', message: expect.stringContaining('XDG_RUNTIME_DIR is not set') as unknown }],
    });
  });

  it('roots that do not exist are fine, and only the roots themselves are stat-ed (not their parents)', () => {
    const fs = fakeFs({});
    const r = inspectEnv(ENV_FALLBACK, fs, UID);
    expect(r.ok).toBe(true);
    expect(fs.statted).toEqual([PATHS.config, PATHS.data, PATHS.runtime]);
  });

  it('an owner that is not the current user is refused on each of the three roots, whatever the mode', () => {
    for (const [which, path, env] of [
      ['config', PATHS.config, ENV_FALLBACK],
      ['data', PATHS.data, ENV_FALLBACK],
      ['runtime', PATHS.runtime, ENV_FALLBACK],
      ['runtime', PATHS.runtimeXdg, ENV_XDG],
    ] as const) {
      const table: Record<string, RootStat> = { [path]: dir(0o700, 0) };
      if (env === ENV_XDG) table[PATHS.base] = dir(0o700);
      const r = inspectEnv(env, fakeFs(table), UID);
      expect(r, which).toMatchObject({ ok: false, issues: [{ path: 'roots.' + which, code: 'root-owner' }] });
    }
  });

  it('not a directory: root-not-dir', () => {
    const r = inspectEnv(ENV_FALLBACK, fakeFs({ [PATHS.data]: { kind: 'ok', isDirectory: false, uid: UID, mode: 0o100600 } }), UID);
    expect(r).toMatchObject({ ok: false, issues: [{ path: 'roots.data', code: 'root-not-dir' }] });
  });

  it('EACCES, ERR_ACCESS_DENIED and ELOOP fail closed as root-unreadable; ENOENT and ENOTDIR (missing) are fine', () => {
    for (const code of ['EACCES', 'ERR_ACCESS_DENIED', 'ELOOP', 'EIO']) {
      const r = inspectEnv(ENV_FALLBACK, fakeFs({ [PATHS.data]: { kind: 'error', code } }), UID);
      expect(r, code).toMatchObject({ ok: false, issues: [{ path: 'roots.data', code: 'root-unreadable' }] });
      expect(JSON.stringify(r)).toContain(code);
    }
    expect(inspectEnv(ENV_FALLBACK, fakeFs({ [PATHS.data]: { kind: 'missing' } }), UID).ok).toBe(true);
  });

  it('all roots are inspected and every refusal reported', () => {
    const r = inspectEnv(ENV_FALLBACK, fakeFs({ [PATHS.config]: dir(0o777), [PATHS.data]: dir(0o700, 0), [PATHS.runtime]: dir(0o770) }), UID);
    expect(r).toMatchObject({
      ok: false,
      issues: [
        { path: 'roots.config', code: 'root-writable' },
        { path: 'roots.data', code: 'root-owner' },
        { path: 'roots.runtime', code: 'root-writable' },
      ],
    });
  });

  it('the refusal text names the mode class and the root, and carries no path', () => {
    const r = inspectEnv(ENV_FALLBACK, fakeFs({ [PATHS.config]: dir(0o777) }), UID);
    if (r.ok) throw new Error('expected a refusal');
    expect(r.issues[0]?.message).toContain('config root is writable by group or others (mode 0777)');
    expect(JSON.stringify(r)).not.toContain('/c');
  });

  it('no root resolvable: the config root keeps the loader code, the data root is root-invalid, nothing is stat-ed', () => {
    const fs = fakeFs({});
    const r = inspectEnv({}, fs, UID);
    expect(r).toMatchObject({ ok: false, issues: [{ path: '', code: 'root' }, { path: 'roots.data', code: 'root-invalid' }] });
    expect(fs.statted).toEqual([]);
    expect(resolveConfigRoot({}).ok).toBe(false);
  });
});

describe('inspectRoots with XDG_RUNTIME_DIR set (D6: unsafe means refuse, never a fallback)', () => {
  const xdgFs = (base: RootStat | undefined, inner?: RootStat): FakeFs => {
    const table: Record<string, RootStat> = {};
    if (base !== undefined) table[PATHS.base] = base;
    if (inner !== undefined) table[PATHS.runtimeXdg] = inner;
    return fakeFs(table);
  };

  it('a 0700 user-owned base: ok, source xdg, runtime root <base>/zeryth, no fallback marker', () => {
    const r = inspectEnv(ENV_XDG, xdgFs(dir(0o700)), UID);
    expect(r).toMatchObject({ ok: true, runtimeSource: 'xdg', markers: [] });
  });

  it('unsafe base variants are runtime-unsafe: foreign owner, 0755, sticky 1777, not a dir, missing', () => {
    const variants: Array<[string, RootStat | undefined]> = [
      ['foreign owner', dir(0o700, 0)],
      ['0755', dir(0o755)],
      ['0750', dir(0o750)],
      ['0705', dir(0o705)],
      ['1777', dir(0o1777, 0)],
      ['1777 own', dir(0o1777)],
      ['not a dir', { kind: 'ok', isDirectory: false, uid: UID, mode: 0o100600 }],
      ['missing', undefined],
      ['ENOTDIR', { kind: 'missing' }],
    ];
    for (const [name, base] of variants) {
      const r = inspectEnv(ENV_XDG, xdgFs(base), UID);
      expect(r, name).toMatchObject({ ok: false, issues: [{ path: 'roots.runtime', code: 'runtime-unsafe' }] });
      if (!r.ok) expect(r.issues[0]?.message).toContain('fix or unset XDG_RUNTIME_DIR');
    }
  });

  it('a base that cannot be inspected fails closed (root-unreadable)', () => {
    expect(inspectEnv(ENV_XDG, xdgFs({ kind: 'error', code: 'ERR_ACCESS_DENIED' }), UID)).toMatchObject({
      ok: false,
      issues: [{ path: 'roots.runtime', code: 'root-unreadable' }],
    });
  });

  it('the base is checked against 0o077 and <base>/zeryth against the root rule (0755 inside a 0700 base is a marker, not a refusal)', () => {
    expect(inspectEnv(ENV_XDG, xdgFs(dir(0o700), dir(0o755)), UID)).toMatchObject({ ok: true, markers: [{ id: 'root-readable' }] });
    expect(inspectEnv(ENV_XDG, xdgFs(dir(0o700), dir(0o770)), UID)).toMatchObject({ ok: false, issues: [{ path: 'roots.runtime', code: 'root-writable' }] });
  });

  it('a relative XDG_RUNTIME_DIR is root-invalid, nothing is stat-ed for it', () => {
    const fs = fakeFs({});
    const r = inspectEnv({ ...ENV_FALLBACK, XDG_RUNTIME_DIR: 'rel' }, fs, UID);
    expect(r).toMatchObject({ ok: false, issues: [{ path: 'roots.runtime', code: 'root-invalid' }] });
    expect(fs.statted).not.toContain('rel');
  });

  it('inspection creates and changes nothing', () => {
    const fs = xdgFs(dir(0o755), dir(0o777));
    inspectEnv(ENV_XDG, fs, UID);
    inspectEnv(ENV_FALLBACK, fs, UID);
    expect(fs.mkdir).not.toHaveBeenCalled();
    expect(fs.chmod).not.toHaveBeenCalled();
    expect(Object.keys(fs).filter((k) => !['statted', 'mkdir', 'chmod', 'stat'].includes(k))).toEqual([]);
  });
});

describe('resolveRoots: one physical path per root', () => {
  const CTX = { cwd: '/ws/project', install: '/opt/zeryth' };
  const ENV = { HOME: '/hm/u', XDG_CONFIG_HOME: '/hm/u/cfg', XDG_DATA_HOME: '/hm/u/data' };

  /** A file system with these symlinks (a directory, and where it really is) and these existing real directories. */
  function fsWith(links: Record<string, string>, dirs: readonly string[]): PhysicalFs {
    const real = (p: string): string => {
      for (const [from, to] of Object.entries(links)) {
        if (p === from) return to;
        if (p.startsWith(from + '/')) return to + p.slice(from.length);
      }
      return p;
    };
    return { isDirectory: (p) => dirs.includes(real(p)), realpath: real };
  }

  it('a symlinked XDG directory resolves to its physical path; names that do not exist yet are appended unchanged', () => {
    const fs = fsWith({ '/hm/u/cfg': '/mnt/dotfiles/cfg' }, ['/hm', '/hm/u', '/mnt/dotfiles/cfg', '/hm/u/data']);
    const r = resolveRoots(ENV, { ...CTX, pathFs: fs });
    expect(r).toMatchObject({ ok: true, roots: { config: '/mnt/dotfiles/cfg/zeryth', data: '/hm/u/data/zeryth', runtime: '/hm/u/data/zeryth/run', workspace: '/ws/project', install: '/opt/zeryth' } });
  });

  it('a symlink whose target has a * , or newline is refused after resolving, although the variable is clean', () => {
    for (const bad of ['/mnt/st*r', '/mnt/co,mma', '/mnt/nl\n']) {
      const fs = fsWith({ '/hm/u/cfg': bad }, ['/hm', '/hm/u', bad, '/hm/u/data']);
      const r = resolveRoots(ENV, { ...CTX, pathFs: fs });
      expect(r, JSON.stringify(bad)).toMatchObject({ ok: false, issues: [{ path: 'roots.config', code: 'root-chars' }] });
      expect(JSON.stringify(r)).not.toContain('mnt');
    }
  });

  it('a variable with *, a comma, a newline, a dot segment, an empty segment or a trailing slash is refused, and the message names only the kind', () => {
    for (const bad of ['/h/st*r', '/h/co,mma', '/h/nl\n', '/h/../x', '/h/./x', '/h//x', '/h/x/']) {
      const r = resolveRoots({ HOME: '/hm/u', XDG_CONFIG_HOME: bad, XDG_DATA_HOME: '/hm/u/data' }, { ...CTX, pathFs: identityPathFs });
      expect(r, JSON.stringify(bad)).toMatchObject({ ok: false, issues: [{ path: 'roots.config' }] });
      expect(JSON.stringify(r), JSON.stringify(bad)).not.toContain('/h/');
      expect(JSON.stringify(r)).toContain('the config directory');
    }
    const home = resolveRoots({ HOME: '/ho,me' }, { ...CTX, pathFs: identityPathFs });
    expect(home).toMatchObject({ ok: false, issues: [{ path: 'roots.home' }, { path: 'roots.home' }] });
  });

  it('a directory that exists but cannot be looked up is refused as unresolvable, never guessed', () => {
    const denied: PhysicalFs = {
      isDirectory: () => {
        throw Object.assign(new Error('x'), { code: 'ERR_ACCESS_DENIED' });
      },
      realpath: (p) => p,
    };
    expect(resolveRoots(ENV, { ...CTX, pathFs: denied })).toMatchObject({ ok: false, issues: [{ path: 'roots.config', code: 'root-unreadable' }, { path: 'roots.data' }, { path: 'roots.runtime' }] });
  });

  it('HOME is the process.env value the launcher used: it is read from the env argument, never from os.homedir()', () => {
    const r = resolveRoots({ HOME: '/hm/u' }, { ...CTX, pathFs: identityPathFs });
    expect(r).toMatchObject({ ok: true, roots: { config: '/hm/u/.config/zeryth', data: '/hm/u/.local/share/zeryth', home: '/hm/u' } });
  });
});
