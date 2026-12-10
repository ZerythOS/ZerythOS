// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Unit tests for the zeryth command line (src/cli). The built, packed and installed binary is tested end to end in
// test/e2e/boot.e2e.ts.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { ConfigFs } from '../../src/config/index.ts';
import { nodeConfigFs } from '../../src/config/index.ts';
import { InlinedPackagesSchema, RESERVED_NOTICES, type VersionInfo, parseInlinedList, printable, sourceUrl, versionText } from '../../src/cli/notices.ts';
import { COMMANDS, type CliContext, EXIT_FAIL, EXIT_OK, EXIT_USAGE, USAGE, asciiJson, runCli } from '../../src/cli/run.ts';
import { VERSION } from '../../src/version.ts';
import { fakePermission, fakeProbeFs, fakeSelfcheck, launcherSelfcheck, processEnv } from '../support/fake-permission.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const ZOD = { name: 'zod', version: '4.6.7', license: 'MIT', copyright: 'Copyright (c) 2025 Colin McDonnell' };
const INFO: VersionInfo = {
  version: '1.2.3',
  paths: { license: '/p/LICENSE', trademarks: '/p/TRADEMARKS.md', thirdParty: '/p/dist/THIRD_PARTY_NOTICES' },
  inlined: [ZOD],
};

function ctx(argv: readonly string[], over: Partial<CliContext> = {}): { ctx: CliContext; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    ctx: {
      argv,
      env: {
        HOME: process.env['HOME'],
        XDG_CONFIG_HOME: process.env['XDG_CONFIG_HOME'],
        XDG_DATA_HOME: process.env['XDG_DATA_HOME'],
        XDG_RUNTIME_DIR: process.env['XDG_RUNTIME_DIR'],
      },
      presentNames: [],
      umask: { inherited: 0o022, current: 0o077 },
      uid: process.getuid?.() ?? -1,
      io: { out: (t) => out.push(t), err: (t) => err.push(t) },
      version: INFO,
      isFile: () => true,
      selfcheck: fakeSelfcheck(),
      ...over,
    },
  };
}

function configFile(text: string): void {
  const dir = join(process.env['XDG_CONFIG_HOME'] ?? '/nonexistent', 'zeryth');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.yaml'), text);
}

describe('version and notices', () => {
  it('parseInlinedList: no list from source, the list from a build, and "invalid" (never an empty list) for a bad one', () => {
    expect(parseInlinedList(undefined)).toBeUndefined();
    expect(parseInlinedList(JSON.stringify([ZOD]))).toEqual([ZOD]);
    expect(parseInlinedList('[]')).toEqual([]);
    for (const bad of ['', 'not json', '{}', '[{"name":"zod"}]', JSON.stringify([{ ...ZOD, extra: 1 }]), JSON.stringify([{ ...ZOD, name: '' }]), 'null']) {
      expect(parseInlinedList(bad), bad).toBe('invalid');
    }
  });

  it('VERSION matches package.json', () => {
    const pkg: unknown = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    expect(pkg).toMatchObject({ version: VERSION });
  });

  it('prints the version, the AGPL and trademark notices, the reserved notices and every inlined package', () => {
    const text = versionText(INFO);
    const lines = text.split('\n');
    expect(lines[0]).toBe('zeryth 1.2.3');
    expect(text).toContain('(AGPL-3.0-or-later). This program comes with ABSOLUTELY NO WARRANTY');
    expect(text).toContain('  Licence text: /p/LICENSE\n');
    expect(text).toContain('  Policy: /p/TRADEMARKS.md\n');
    expect(text).toContain('Third-party notices: /p/dist/THIRD_PARTY_NOTICES\n');
    expect(text).not.toContain('pi-tui');
    expect(text).not.toContain('kimi-code');
    expect(text).not.toContain('Zechner');
    expect(text).not.toContain('Moonshot');
    expect(text).toContain('  zod 4.6.7 (MIT) Copyright (c) 2025 Colin McDonnell [inlined]\n');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('says so when running from source (nothing inlined)', () => {
    expect(versionText({ ...INFO, inlined: undefined })).toContain('(running from source: no dependencies are inlined)');
  });

  it('the terminal UI notices are gone: no reserved entries, nothing in THIRD_PARTY_NOTICES', () => {
    const notices = readFileSync(join(ROOT, 'THIRD_PARTY_NOTICES'), 'utf8');
    expect(RESERVED_NOTICES).toEqual([]);
    for (const gone of ['pi-tui', 'kimi-code', 'Zechner', 'Moonshot', 'Terminal UI']) expect(notices, gone).not.toContain(gone);
    expect(notices).not.toContain('Permission is hereby granted, free of charge');
  });

  it('prints the source URL for the version and the free-software sentence', () => {
    const lines = versionText(INFO).split('\n');
    expect(lines).toContain('Source code: https://github.com/ZerythOS/ZerythOS/tree/v1.2.3');
    expect(lines).toContain('This is free software: you may redistribute and/or modify it under the terms of the GNU Affero General Public License, version 3 or later.');
    expect(sourceUrl('1.2.3-rc.1')).toBe('https://github.com/ZerythOS/ZerythOS/tree/v1.2.3-rc.1');
    expect(sourceUrl('1\u001b[2J')).toBe('https://github.com/ZerythOS/ZerythOS/tree/v1\\u{1b}[2J');
  });

  it('package.json names the repository and homepage the --version source line points at', () => {
    const pkg: unknown = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    expect(pkg).toMatchObject({
      repository: { type: 'git', url: 'git+https://github.com/ZerythOS/ZerythOS.git' },
      homepage: 'https://github.com/ZerythOS/ZerythOS',
    });
    expect(readFileSync(join(ROOT, 'README.md'), 'utf8')).toContain('Source code: <https://github.com/ZerythOS/ZerythOS>');
  });

  it('escapes everything outside printable ASCII in paths and package fields', () => {
    expect(printable('/a/\u001b]52;c;eA==\u0007b')).toBe('/a/\\u{1b}]52;c;eA==\\u{7}b');
    expect(printable('x‮y​z\u0085')).toBe('x\\u{202e}y\\u{200b}z\\u{85}');
    expect(printable('é😀')).toBe('\\u{e9}\\u{1f600}');
    expect(printable('a'.repeat(50), 10)).toBe('a'.repeat(10) + '...');
    const text = versionText({ ...INFO, paths: { ...INFO.paths, license: '/p/\u001b[2J' }, inlined: [{ ...ZOD, name: 'x\u009b' }] });
    expect(text).not.toMatch(/[^\x20-\x7e\n]/);
  });

  it('the inlined-package list schema is strict and bounded', () => {
    expect(InlinedPackagesSchema.safeParse(INFO.inlined).success).toBe(true);
    expect(InlinedPackagesSchema.safeParse([{ ...ZOD, extra: 1 }]).success).toBe(false);
    expect(InlinedPackagesSchema.safeParse([{ ...ZOD, copyright: '' }]).success).toBe(false);
    expect(InlinedPackagesSchema.safeParse('[]').success).toBe(false);
  });
});

describe('runCli', () => {
  it('--version and -V print the notices and exit 0 when every notice file exists', () => {
    for (const flag of ['--version', '-V']) {
      const t = ctx([flag]);
      expect(runCli(t.ctx)).toBe(EXIT_OK);
      expect(t.out.join('')).toBe(versionText(INFO));
      expect(t.err).toEqual([]);
    }
  });

  it('--version exits 1 and names each notice file missing from the installation', () => {
    const t = ctx(['--version'], { isFile: (p) => p !== '/p/TRADEMARKS.md' && p !== '/p/dist/THIRD_PARTY_NOTICES' });
    expect(runCli(t.ctx)).toBe(EXIT_FAIL);
    expect(t.out.join('')).toBe(versionText(INFO));
    expect(t.err).toEqual([
      'zeryth: notice file missing from this installation: /p/TRADEMARKS.md\n',
      'zeryth: notice file missing from this installation: /p/dist/THIRD_PARTY_NOTICES\n',
    ]);
  });

  it('--help prints the usage; no command or an unknown one is a usage error on stderr', () => {
    const help = ctx(['-h']);
    expect(runCli(help.ctx)).toBe(EXIT_OK);
    expect(help.out.join('')).toBe(USAGE);
    const none = ctx([]);
    expect(runCli(none.ctx)).toBe(EXIT_USAGE);
    expect(none.out).toEqual([]);
    expect(none.err.join('')).toContain('no command given');
    for (const argv of [['--versions'], ['--version', 'x'], ['config'], ['config', 'check', 'x'], ['CONFIG', 'check'], ['\u001b[31m']]) {
      const t = ctx(argv);
      expect(runCli(t.ctx), argv.join(' ')).toBe(EXIT_USAGE);
      expect(t.out).toEqual([]);
      expect(t.err.join('')).toContain('unknown command or option');
      expect(t.err.join('')).not.toContain('\u001b');
    }
  });

  it('config check with no config file reports the defaults', () => {
    const t = ctx(['config', 'check']);
    expect(runCli(t.ctx)).toBe(EXIT_OK);
    const got: unknown = JSON.parse(t.out.join(''));
    expect(got).toEqual({
      ok: true,
      command: 'config check',
      version: '1.2.3',
      source: 'defaults',
      root: join(process.env['XDG_CONFIG_HOME'] ?? '', 'zeryth'),
      dataRoot: join(process.env['XDG_DATA_HOME'] ?? '', 'zeryth'),
      runtimeRoot: join(process.env['XDG_RUNTIME_DIR'] ?? '', 'zeryth'),
      runtimeSource: 'xdg',
      umask: '0077',
      umaskInherited: '0022',
      permission: 'on',
      launcher: false,
      mode: 'direct',
      markers: [],
      providers: [],
    });
  });

  it('config check reports the providers of a valid config, without key names', () => {
    configFile('providers:\n  - id: mock\n    kind: openai-chat\n    baseURL: http://127.0.0.1:9/v1\n    keyName: MOCK_KEY\n');
    const t = ctx(['config', 'check']);
    expect(runCli(t.ctx)).toBe(EXIT_OK);
    expect(t.out.join('')).not.toContain('MOCK_KEY');
    const got: unknown = JSON.parse(t.out.join(''));
    expect(got).toMatchObject({ ok: true, source: 'file', providers: [{ id: 'mock', kind: 'openai-chat', baseURL: 'http://127.0.0.1:9/v1' }] });
  });

  it('config check exits 1 with the issues of an invalid config, as inert ASCII JSON', () => {
    configFile('providers:\n  - id: mock\n    kind: openai-chat\n    baseURL: http://203.0.113.9/v1\nui:\n  "th‮me\u001b": dark\n');
    const t = ctx(['config', 'check']);
    expect(runCli(t.ctx)).toBe(EXIT_FAIL);
    const out = t.out.join('');
    expect(out).toMatch(/^[\x20-\x7e]*\n$/);
    const got: unknown = JSON.parse(out);
    expect(got).toMatchObject({ ok: false, command: 'config check' });
    expect(out).toContain('providers[0].baseURL');
  });

  it('config check fails cleanly when no config root can be resolved', () => {
    const t = ctx(['config', 'check'], { env: {} });
    expect(runCli(t.ctx)).toBe(EXIT_FAIL);
    const got: unknown = JSON.parse(t.out.join(''));
    // The config root keeps the loader's `root` code; the data root is reported too (the runtime root has no base then).
    expect(got).toMatchObject({ ok: false, issues: [{ path: '', code: 'root' }, { path: 'roots.data', code: 'root-invalid' }] });
  });

  it('asciiJson escapes every character outside printable ASCII and stays valid JSON', () => {
    const value = { s: 'a\u0000\u001b\u007f\u0085‮ é😀"\\' };
    const text = asciiJson(value);
    expect(text).toMatch(/^[\x20-\x7e]*$/);
    const back: unknown = JSON.parse(text);
    expect(back).toEqual(value);
  });
});

/** A ConfigFs that counts what it is asked to read (T-3): a refused startup must not open the config file at all. */
function spyFs(): { fs: ConfigFs; reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    fs: {
      readRegularFile(path, max) {
        reads.push(path);
        return nodeConfigFs.readRegularFile(path, max);
      },
    },
  };
}

const REFUSED_ENV = ['NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_USE_ENV_PROXY'];

describe('startup checks in runCli (T-3, T-6)', () => {
  it('T-3: a refused environment stops before the config file is opened, even when it is invalid', () => {
    configFile('this: [is not valid');
    for (const name of REFUSED_ENV) {
      const spy = spyFs();
      const t = ctx(['config', 'check'], { presentNames: ['PATH', name], configFs: spy.fs });
      expect(runCli(t.ctx), name).toBe(EXIT_FAIL);
      expect(spy.reads, name).toEqual([]);
      const got: unknown = JSON.parse(t.out.join(''));
      expect(got).toMatchObject({ ok: false, command: 'config check', issues: [{ path: 'env.' + name, code: 'env-refused' }] });
    }
  });

  it('T-3: a group-writable config root stops before the config file is opened', () => {
    configFile('this: [is not valid');
    chmodSync(join(process.env['XDG_CONFIG_HOME'] ?? '/nonexistent', 'zeryth'), 0o770);
    const spy = spyFs();
    const t = ctx(['config', 'check'], { configFs: spy.fs });
    expect(runCli(t.ctx)).toBe(EXIT_FAIL);
    expect(spy.reads).toEqual([]);
    const got: unknown = JSON.parse(t.out.join(''));
    expect(got).toMatchObject({ ok: false, issues: [{ path: 'roots.config', code: 'root-writable' }] });
  });

  it('T-3: with no refusal the config file is opened exactly once', () => {
    const spy = spyFs();
    const t = ctx(['config', 'check'], { configFs: spy.fs });
    expect(runCli(t.ctx)).toBe(EXIT_OK);
    expect(spy.reads).toHaveLength(1);
  });

  it('T-6: every command in the table refuses with NODE_TLS_REJECT_UNAUTHORIZED set, and its handler is never called', () => {
    expect(COMMANDS.length).toBeGreaterThan(0);
    for (const command of COMMANDS) {
      const handler = vi.spyOn(command, 'run');
      const spy = spyFs();
      const t = ctx(command.words, { presentNames: ['NODE_TLS_REJECT_UNAUTHORIZED'], configFs: spy.fs });
      expect(runCli(t.ctx), command.words.join(' ')).toBe(EXIT_FAIL);
      expect(handler).not.toHaveBeenCalled();
      expect(spy.reads).toEqual([]);
      handler.mockRestore();
    }
  });

  it('T-6: the exempt shapes are exactly --version, -V, --help and -h as the only argument, and the usage error', () => {
    for (const argv of [['--version'], ['-V'], ['--help'], ['-h']]) {
      const t = ctx(argv, { presentNames: REFUSED_ENV, rootFs: { stat: () => ({ kind: 'error', code: 'EACCES' }) } });
      expect(runCli(t.ctx), argv.join(' ')).toBe(EXIT_OK);
    }
    for (const argv of [[], ['--versions'], ['--version', 'x'], ['config'], ['config', 'check', 'x']]) {
      const t = ctx(argv, { presentNames: REFUSED_ENV });
      expect(runCli(t.ctx), argv.join(' ')).toBe(EXIT_USAGE);
    }
  });

  it('T-6 (property): for any argv, with a refused env and a failing root check, only the four exempt shapes succeed, everything else is env-refused or a usage error, and no config is read', () => {
    const EXEMPT = new Set(['--version', '-V', '--help', '-h']);
    // Real words and combos first (a bare random string would never reach 'doctor'): a direct `if` branch for a new
    // command in runCli is only caught if the generator can produce its argv.
    const words = ['config', 'check', '--version', '-V', '--help', '-h', 'doctor', 'chat', 'run', 'init', 'login', 'version', 'help', '--', '-', 'CONFIG'];
    const known = fc.constantFrom(...words);
    const word = fc.oneof({ weight: 4, arbitrary: known }, { weight: 1, arbitrary: fc.string({ maxLength: 12 }) });
    const argv = fc.oneof(
      fc.array(word, { maxLength: 4 }),
      known.map((w) => [w]),
      fc.tuple(fc.constantFrom('config', 'doctor', 'chat'), fc.constantFrom('check', 'doctor', '--help', '-V')).map(([a, b]) => [a, b]),
      fc.tuple(fc.constantFrom('--version', '-V', '--help', '-h'), word).map(([a, b]) => [a, b]),
    );
    fc.assert(
      fc.property(argv, (given) => {
        const spy = spyFs();
        const t = ctx(given, { presentNames: REFUSED_ENV, configFs: spy.fs, rootFs: { stat: () => ({ kind: 'error', code: 'EACCES' }) } });
        const code = runCli(t.ctx);
        const exempt = given.length === 1 && EXEMPT.has(given[0] ?? '');
        if (exempt) {
          expect(code).toBe(EXIT_OK);
        } else if (code !== EXIT_USAGE) {
          expect(code).toBe(EXIT_FAIL);
          expect(t.out.join('') + t.err.join('')).toContain('env-refused');
        }
        expect(spy.reads).toEqual([]);
      }),
      { numRuns: 500 },
    );
  });

  it('config check prints the markers of the environment, in the table order, and the ca-file marker without the path', () => {
    configFile('net:\n  caFile: /etc/ssl/canary-ca.pem\n');
    chmodSync(join(process.env['XDG_CONFIG_HOME'] ?? '/nonexistent', 'zeryth'), 0o700);
    // SSL_CERT_FILE was in the environment of the launcher and removed by it: it arrives through ZERYTH_LAUNCH_STRIPPED.
    const t = ctx(['config', 'check'], {
      presentNames: ['https_proxy', 'HTTPS_PROXY', 'ZZ\u001b[31m'],
      selfcheck: launcherSelfcheck(processEnv(), { launchStripped: 'SSL_CERT_FILE' }),
    });
    expect(runCli(t.ctx)).toBe(EXIT_OK);
    const out = t.out.join('');
    expect(out).not.toContain('canary-ca');
    const got = z.object({ markers: z.array(z.object({ id: z.string(), level: z.string(), message: z.string() })) }).parse(JSON.parse(out));
    expect(got.markers.map((m) => m.id)).toEqual(['env-ignored', 'env-ignored', 'ca-file']);
    expect(got.markers[0]?.message.startsWith('SSL_CERT_FILE ')).toBe(true);
    expect(got.markers[1]?.message.startsWith('HTTPS_PROXY ')).toBe(true);
    expect(got.markers.every((m) => m.level === 'red')).toBe(true);
    expect(out).not.toContain('https_proxy');
  });
});

// --- the dispatch cannot grow a branch that skips the startup checks -----------------------------------------

/** Every call the startup checks could make, on one list: the root stat, the permission API, the probe file system, the config read. */
function spies(over: { presentNames?: readonly string[] } = {}): { ctx: (argv: readonly string[]) => CliContext; calls: string[]; out: string[]; err: string[] } {
  const calls: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const base = fakeSelfcheck();
  const permission = fakePermission();
  const probeFs = fakeProbeFs();
  const selfcheck = {
    ...base,
    permission: {
      has: (scope: string, reference?: string): boolean => {
        calls.push('has:' + scope);
        return permission.has(scope, reference);
      },
      drop: (scope: string): void => {
        calls.push('drop:' + scope);
        permission.drop(scope);
      },
    },
    probeFs: {
      createExclusive: (path: string): void => {
        calls.push('probe');
        probeFs.createExclusive(path);
      },
      unlink: (path: string): void => {
        calls.push('unlink');
        probeFs.unlink(path);
      },
    },
  };
  const configFs: ConfigFs = {
    readRegularFile(path, max) {
      calls.push('read');
      return nodeConfigFs.readRegularFile(path, max);
    },
  };
  return {
    calls,
    out,
    err,
    ctx: (argv) => ({
      argv,
      env: { HOME: process.env['HOME'], XDG_CONFIG_HOME: process.env['XDG_CONFIG_HOME'], XDG_DATA_HOME: process.env['XDG_DATA_HOME'], XDG_RUNTIME_DIR: process.env['XDG_RUNTIME_DIR'] },
      presentNames: over.presentNames ?? [],
      umask: { inherited: 0o022, current: 0o077 },
      uid: process.getuid?.() ?? -1,
      io: { out: (t) => out.push(t), err: (t) => err.push(t) },
      version: INFO,
      isFile: () => true,
      rootFs: {
        stat: () => {
          calls.push('stat');
          return { kind: 'error', code: 'EACCES' };
        },
      },
      configFs,
      selfcheck,
    }),
  };
}

function literalsOf(file: string): string[] {
  const text = readFileSync(join(ROOT, 'src', 'cli', file), 'utf8');
  const out: string[] = [];
  for (const m of text.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g)) out.push(m[1] ?? m[2] ?? '');
  return out.filter((v) => /^-{0,2}[A-Za-z][A-Za-z0-9-]{0,23}$/.test(v));
}

describe('nothing but the four exempt shapes and the usage error gets past the startup checks', () => {
  // The files that see argv. startup.ts, selfcheck.ts and doctor.ts are handed no argv at all (checked below), so their
  // string literals cannot be what a branch in the dispatch compares with.
  const ARGV_FILES = ['run.ts', 'main.ts', 'notices.ts'];

  it('startup.ts, selfcheck.ts and doctor.ts never mention argv', () => {
    for (const f of ['startup.ts', 'selfcheck.ts', 'doctor.ts']) expect(readFileSync(join(ROOT, 'src', 'cli', f), 'utf8'), f).not.toMatch(/\bargv\b/);
  });

  it('every argv of length 0 to 3 over every literal token of the dispatch files, the command words and two sentinels: only the exempt shapes pass, a command is refused, the rest is a usage error', () => {
    const tokens = [...new Set([...ARGV_FILES.flatMap(literalsOf), ...COMMANDS.flatMap((c) => c.words), '', '--zq-sentinel-flag'])];
    // The set may grow, but on purpose: the test is exhaustive, so its size is bounded.
    expect(tokens.length, 'token count: ' + String(tokens.length)).toBeLessThanOrEqual(80);
    const EXEMPT = new Set(['--version', '-V', '--help', '-h']);
    const commands = new Set(COMMANDS.map((c) => c.words.join('\u0000')));
    let runs = 0;
    const check = (argv: string[]): void => {
      runs += 1;
      const s = spies({ presentNames: ['NODE_TLS_REJECT_UNAUTHORIZED'] });
      const code = runCli(s.ctx(argv));
      const exempt = argv.length === 1 && EXEMPT.has(argv[0] ?? '');
      if (exempt) {
        expect(code, argv.join(' ')).toBe(EXIT_OK);
      } else if (commands.has(argv.join('\u0000'))) {
        expect(code, argv.join(' ')).toBe(EXIT_FAIL);
        expect(s.out.join(''), argv.join(' ')).toContain('env-refused');
      } else {
        expect(code, argv.join(' ')).toBe(EXIT_USAGE);
      }
      // A refused run reads no config file, and a usage error or an exempt shape touches nothing at all (next test).
      expect(s.calls.filter((c) => c === 'read'), argv.join(' ')).toEqual([]);
    };
    check([]);
    for (const a of tokens) {
      check([a]);
      for (const b of tokens) {
        check([a, b]);
        for (const c of tokens) check([a, b, c]);
      }
    }
    expect(runs).toBeGreaterThan(tokens.length ** 3);
  });

  it('runCli returns only through version(ctx), the help EXIT_OK, runCommand(...) and the final EXIT_USAGE', () => {
    const text = readFileSync(join(ROOT, 'src', 'cli', 'run.ts'), 'utf8');
    const start = text.indexOf('export function runCli(ctx: CliContext): number {');
    expect(start).toBeGreaterThan(-1);
    const end = text.indexOf('\n}\n', start);
    const body = text.slice(start, end);
    const returns = [...body.matchAll(/\breturn\b[^;]*;/g)].map((m) => m[0]);
    expect(returns).toEqual(['return version(ctx);', 'return EXIT_OK;', 'return runCommand(ctx, command);', 'return EXIT_USAGE;']);
  });

  it('on EXIT_USAGE stdout is empty, stderr starts with the fixed text, and the root stat, the permission API and the probe file system saw no call', () => {
    for (const argv of [[], ['--versions'], ['config'], ['config', 'check', 'x'], ['doctor', 'x'], ['CONFIG', 'check'], ['--version', 'x'], ['\u001b[2J']]) {
      const s = spies();
      expect(runCli(s.ctx(argv)), argv.join(' ')).toBe(EXIT_USAGE);
      expect(s.out, argv.join(' ')).toEqual([]);
      const err = s.err.join('');
      expect(err.startsWith('zeryth: no command given') || err.startsWith('zeryth: unknown command or option:'), argv.join(' ')).toBe(true);
      expect(s.calls, argv.join(' ')).toEqual([]);
    }
    // The exempt shapes touch nothing either.
    for (const argv of [['--version'], ['-V'], ['--help'], ['-h']]) {
      const s = spies();
      runCli(s.ctx(argv));
      expect(s.calls, argv.join(' ')).toEqual([]);
    }
  });

  it('doctor goes through runCommand: refused on a refused environment before anything is read, and it runs the drop', () => {
    const refused = spies({ presentNames: ['NODE_USE_ENV_PROXY'] });
    expect(runCli(refused.ctx(['doctor']))).toBe(EXIT_FAIL);
    expect(refused.out.join('')).toContain('"command":"doctor"');
    expect(refused.calls.filter((c) => c === 'read' || c.startsWith('drop:'))).toEqual([]);
  });
});
