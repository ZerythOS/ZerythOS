// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// P0 exit gate (atlas-redesign 8.2): the built binary boots, end to end, as a user would get it.
//   1. scripts/build.mjs bundles src/cli/main.ts with the native esbuild binary (it proves that itself);
//   2. `npm pack` makes the tarball; `npm install` puts it into a fresh temp project, offline, with the two runtime
//      dependencies seeded from this checkout's lockfile-verified node_modules (no registry access in the test);
//   3. the installed bin (node_modules/.bin/zeryth, the launcher, run through its shebang) is started as a separate process, with a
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
// The build, pack, install, mock-process and env helpers live in test/support/packed-binary.ts (shared with the
// test/security e2e files); the tests below are unchanged apart from the two edits P1-01 needs: `config check` reports
// more fields (CheckOk), and the permission-model run also reads the data and runtime roots, which startup now inspects.
// Not covered here (P1): a model call through net/, the record-vs-mock byte check, the netns/strace egress proof (A-12),
// and enforcing the permission model on the shipped binary itself.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CheckFail,
  CheckOk,
  type MockProcess,
  PackageJson,
  type Packed,
  ROOT,
  RUNTIME_DEPS,
  type Run,
  binEnv as packedBinEnv,
  installPacked,
  pkg,
  removePacked,
  run,
  runBin,
  startMock,
} from '../support/packed-binary.ts';

let fixture: Packed | undefined;
let work = '';
let install = '';
let home = '';
let configDir = '';
let mock: MockProcess | undefined;
let mockUrl = '';
let tarballFiles: readonly string[] = [];

/** The binary's whole environment: nothing from the test process except PATH (to find node for the shebang). */
function binEnv(): NodeJS.ProcessEnv {
  if (fixture === undefined) throw new Error('fixture not installed');
  return packedBinEnv(fixture);
}

function zeryth(args: readonly string[]): Run {
  if (fixture === undefined) throw new Error('fixture not installed');
  return runBin(fixture, args);
}

beforeAll(async () => {
  fixture = installPacked();
  ({ work, install, home, configDir, tarballFiles } = fixture);
  // The mock provider, as its own process.
  const started = await startMock(fixture);
  mock = started.mock;
  mockUrl = started.url;
  writeFileSync(
    join(configDir, 'zeryth', 'config.yaml'),
    ['providers:', '  - id: mock', '    kind: anthropic-messages', '    baseURL: ' + mockUrl + '/v1', ''].join('\n'),
  );
});

afterAll(async () => {
  try {
    if (mock !== undefined && mock.child.exitCode === null) await mock.stop();
  } finally {
    removePacked(fixture);
  }
});

describe('the packed zeryth binary (P0 boot smoke)', () => {
  it('packs exactly the launcher, the bundle, the notices, the licence and the manifest', () => {
    expect(tarballFiles).toEqual(['LICENSE', 'README.md', 'TRADEMARKS.md', 'bin/zeryth', 'dist/THIRD_PARTY_NOTICES', 'dist/zeryth.mjs', 'package.json']);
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
    // The bin is the launcher: the permission model is on, the grants are the launcher's.
    expect(ok.permission).toBe('on');
    expect(ok.launcher).toBe(true);
    expect(ok.mode).toBe('launcher');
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
    // Startup inspects the data and runtime roots (stat), so the confined run may read them too (HOME-derived here). They
    // do not exist, and Node grants a path that does not exist yet as that exact path only, so each is granted by itself.
    // Each root is resolved to its physical path first, which looks at its first existing ancestor: ~/.local/share does not
    // exist here, so the home directory is granted for the data and runtime roots.
    const perm = ['--permission', '--allow-fs-read=' + pkgDir, '--allow-fs-read=' + configDir, '--allow-fs-read=' + home];
    const before = await mock.report();
    for (const args of [['--version'], ['config', 'check']]) {
      const plain = zeryth(args);
      const confined = run(process.execPath, [...perm, entry, ...args], { cwd: fixture?.cwd ?? work, env: binEnv() });
      expect(confined.stderr).toBe('');
      expect(confined.status).toBe(0);
      if (args[0] === '--version') {
        expect(confined.stdout).toBe(plain.stdout);
      } else {
        // The plain run went through the launcher (which sets the umask itself) and the confined one is direct: only the
        // permission fields and the inherited umask differ.
        const direct = CheckOk.parse(JSON.parse(confined.stdout));
        expect(direct).toEqual({ ...CheckOk.parse(JSON.parse(plain.stdout)), launcher: false, mode: 'direct', umaskInherited: direct.umaskInherited });
      }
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
