// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Unit tests for the startup env table (src/cli/startup.ts). The packed binary shows the same through
// test/security/A-11-env-refuse.e2e.ts; here is the pure logic and the source-shape pin on main.ts.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ENV_STRIPPED_TABLE, checkEnv, checkLeftover, parseLaunch } from '../../src/cli/startup.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const REFUSE = ['NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_USE_ENV_PROXY'];
const MARK = ['NODE_EXTRA_CA_CERTS', 'NODE_USE_SYSTEM_CA', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];
const PROXY = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'];
const TABLE = [...REFUSE, ...MARK, ...PROXY];

describe('env table', () => {
  it('each refuse name gives one issue with the fixed message, path env.<NAME> and no value', () => {
    for (const name of REFUSE) {
      const r = checkEnv([name]);
      expect(r.markers).toEqual([]);
      expect(r.issues).toEqual([{ path: 'env.' + name, code: 'env-refused', message: name + ' is set: unset it, whatever its value' }]);
    }
  });

  it('each marker name gives one red marker naming it and saying ignored', () => {
    for (const name of [...MARK, ...PROXY]) {
      const r = checkEnv([name]);
      expect(r.issues).toEqual([]);
      expect(r.markers).toHaveLength(1);
      expect(r.markers[0]).toMatchObject({ id: 'env-ignored', level: 'red' });
      expect(r.markers[0]?.message.startsWith(name + ' ')).toBe(true);
      expect(r.markers[0]?.message).toContain('ignored');
    }
  });

  it('the proxy names match in any case and collapse to one marker under the upper-case name (I4)', () => {
    const r = checkEnv(['https_proxy', 'HTTPS_PROXY', 'Https_Proxy', 'http_proxy', 'no_proxy']);
    expect(r.markers.map((m) => m.message.split(' ')[0])).toEqual(['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY']);
    expect(JSON.stringify(r)).not.toContain('https_proxy');
  });

  it('the refuse and CA names match the exact name only', () => {
    expect(checkEnv(['node_tls_reject_unauthorized', 'node_use_env_proxy', 'node_extra_ca_certs', 'ssl_cert_file'])).toEqual({ issues: [], markers: [] });
  });

  it('unrelated and similar names give nothing', () => {
    expect(checkEnv(['NODE_ENV', 'NODE_TLS_REJECT_UNAUTHORIZED_X', 'HTTP_PROXY_X', 'XHTTP_PROXY', 'NODE_OPTIONS', 'OPENSSL_CONF', 'PATH', ''])).toEqual({ issues: [], markers: [] });
  });

  it('all refusals are reported, not just the first, and the order is the table order', () => {
    const r = checkEnv(['NODE_USE_ENV_PROXY', 'HTTPS_PROXY', 'NODE_TLS_REJECT_UNAUTHORIZED']);
    expect(r.issues.map((i) => i.path)).toEqual(['env.NODE_TLS_REJECT_UNAUTHORIZED', 'env.NODE_USE_ENV_PROXY']);
  });

  it('property: names without a table entry give an empty result', () => {
    const notTable = fc.string({ maxLength: 40 }).filter((n) => !TABLE.includes(n.toUpperCase()) && !REFUSE.includes(n));
    fc.assert(fc.property(fc.array(notTable, { maxLength: 20 }), (names) => {
      expect(checkEnv(names)).toEqual({ issues: [], markers: [] });
    }));
  });

  it('property: adding a refuse name always refuses; the output holds no name from the input that is not a table name', () => {
    // "ZQ~" is in no fixed message, so its presence in the output would be an echo of an input name.
    const foreign = fc.string({ maxLength: 40 }).map((n) => 'ZQ~' + n);
    fc.assert(
      fc.property(fc.array(foreign, { maxLength: 20 }), fc.constantFrom(...REFUSE), (names, refuse) => {
        const r = checkEnv([...names, refuse]);
        expect(r.issues.map((i) => i.path)).toContain('env.' + refuse);
        expect(JSON.stringify(r)).not.toContain('ZQ~');
      }),
    );
  });

  it('property: deterministic, and independent of the order of the input', () => {
    fc.assert(
      fc.property(fc.shuffledSubarray(TABLE.flatMap((n) => [n, n.toLowerCase()])), (names) => {
        expect(checkEnv(names)).toEqual(checkEnv([...names].reverse()));
      }),
    );
  });
});

describe('env table with the names the launcher removed', () => {
  const launch = (names: string): ReturnType<typeof parseLaunch> => parseLaunch(names);

  it('a removed name is treated as present: the two refused names refuse, with the same fixed message', () => {
    for (const name of REFUSE) {
      expect(checkEnv([], launch(name)).issues).toEqual([{ path: 'env.' + name, code: 'env-refused', message: name + ' is set: unset it, whatever its value' }]);
    }
  });

  it('the four P1-01 "ignored" names keep their id and say they were removed by the launcher', () => {
    for (const name of MARK.filter((n) => !PROXY.includes(n))) {
      const r = checkEnv([], launch(name));
      expect(r.issues).toEqual([]);
      expect(r.markers).toEqual([{ id: 'env-ignored', level: 'red', message: name + ' is set and ignored by zeryth (removed by the launcher)' }]);
      expect(r.markers[0]?.message).toContain('ignored');
    }
    // Present in the environment (a direct run) the text is the old one.
    expect(checkEnv(['SSL_CERT_FILE']).markers[0]?.message).toBe('SSL_CERT_FILE is set and ignored by zeryth');
  });

  it('every other table name gets an env-stripped marker that names it, in the table order', () => {
    const others = ENV_STRIPPED_TABLE.filter((n) => !REFUSE.includes(n) && !MARK.includes(n));
    expect(others).toHaveLength(21);
    const r = checkEnv([], launch([...others].reverse().join(',')));
    expect(r.issues).toEqual([]);
    expect(r.markers.map((m) => m.id)).toEqual(others.map(() => 'env-stripped'));
    expect(r.markers.map((m) => m.message.split(' ')[0])).toEqual([...others]);
    for (const m of r.markers) expect(m.message).toContain('the launcher removed it, it has no effect on this run');
  });

  it('names outside the table are only counted, together, and never shown', () => {
    const r = checkEnv([], launch('NODE_ZZZ,OPENSSL_X,SSL_CERT_Y,PI_TUI_Z,NODE_OPTIONS'));
    expect(r.markers.map((m) => m.message.split(' ')[0])).toEqual(['NODE_OPTIONS', '4']);
    expect(JSON.stringify(r)).not.toContain('ZZZ');
  });

  it('the leftover rule: a table name present is named, the two refused names are left to their own rule, other names are counted', () => {
    expect(checkLeftover(['NODE_OPTIONS'])[0]?.message).toContain('NODE_OPTIONS is still set');
    expect(checkLeftover(['NODE_TLS_REJECT_UNAUTHORIZED'])).toEqual([]);
    expect(checkLeftover(['OPENSSL_ZZZ'])[0]?.message).toContain('1 other variable(s) with a reserved prefix are still set');
    expect(checkLeftover(['PATH', 'NODEX', 'XNODE_', 'SSL_CERTX'])).toEqual([]);
  });

  it('property: the whole output of the env check holds no arbitrary name, removed or present', () => {
    const foreign = fc.stringMatching(/^[A-Za-z0-9_]{1,20}$/).map((n) => 'ZQ~' + n);
    fc.assert(
      fc.property(fc.array(foreign, { maxLength: 30 }), fc.array(foreign, { maxLength: 30 }), (present, removed) => {
        const out = JSON.stringify([checkEnv(present, parseLaunch(removed.join(','))), checkLeftover(present)]);
        expect(out).not.toContain('ZQ~');
      }),
    );
  });
});

describe('main.ts source shape (T-7: the order of umask is not provable from the binary)', () => {
  const text = readFileSync(join(ROOT, 'src', 'cli', 'main.ts'), 'utf8');

  it('the first statement of main() is the process.umask(0o077) call', () => {
    const start = text.indexOf('function main(): void {');
    expect(start).toBeGreaterThan(-1);
    const body = text
      .slice(start + 'function main(): void {'.length)
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '' && !l.startsWith('//'));
    expect(body[0]).toBe('const umaskInherited = process.umask(0o077);');
    expect(body[1]).toBe('const umask = process.umask(0o077);');
  });

  it('the self-check context is built from the live process: the permission API, execArgv, cwd, the Node version and the launcher variable', () => {
    for (const piece of ['permission: process.permission', 'execArgv: process.execArgv', 'nodeVersion: process.versions.node', "launchStripped: process.env['ZERYTH_LAUNCH_STRIPPED']", 'cwd: currentDir()']) {
      expect(text, piece).toContain(piece);
    }
    expect(text).toContain('selfcheck: selfcheckContext(inlined !== undefined)');
  });

  it('the file has no top-level call before the final main();', () => {
    const lines = text.split('\n');
    const last = lines.map((l) => l.trim()).lastIndexOf('main();');
    expect(last).toBeGreaterThan(-1);
    expect(lines.slice(last + 1).filter((l) => l.trim() !== '')).toEqual([]);
    // Top-level statements (column 0) before it: imports, declarations, function definitions. No bare call.
    const topLevelCalls = lines.slice(0, last).filter((l) => /^[A-Za-z_$][\w$.]*\(.*\);\s*$/.test(l));
    expect(topLevelCalls).toEqual([]);
    expect(text.match(/\bmain\(\);/g)).toHaveLength(1);
  });
});
