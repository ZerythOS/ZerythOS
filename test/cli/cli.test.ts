// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Unit tests for the zeryth command line (src/cli). The built, packed and installed binary is tested end to end in
// test/e2e/boot.e2e.ts.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { InlinedPackagesSchema, RESERVED_NOTICES, type VersionInfo, parseInlinedList, printable, sourceUrl, versionText } from '../../src/cli/notices.ts';
import { type CliContext, EXIT_FAIL, EXIT_OK, EXIT_USAGE, USAGE, asciiJson, runCli } from '../../src/cli/run.ts';
import { VERSION } from '../../src/version.ts';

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
      env: { HOME: process.env['HOME'], XDG_CONFIG_HOME: process.env['XDG_CONFIG_HOME'] },
      io: { out: (t) => out.push(t), err: (t) => err.push(t) },
      version: INFO,
      isFile: () => true,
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
    expect(got).toMatchObject({ ok: false, issues: [{ code: 'root' }] });
  });

  it('asciiJson escapes every character outside printable ASCII and stays valid JSON', () => {
    const value = { s: 'a\u0000\u001b\u007f\u0085‮ é😀"\\' };
    const text = asciiJson(value);
    expect(text).toMatch(/^[\x20-\x7e]*$/);
    const back: unknown = JSON.parse(text);
    expect(back).toEqual(value);
  });
});
