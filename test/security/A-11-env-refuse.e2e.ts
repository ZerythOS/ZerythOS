// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// A-11, environment-variable part (P1-01), through the installed binary: NODE_TLS_REJECT_UNAUTHORIZED and
// NODE_USE_ENV_PROXY are refused on presence (any value, empty included); the CA and proxy variables are marked as
// ignored, one marker per table entry under its upper-case name; no value and no arbitrary variable name reaches any
// output; the config file is never parsed when the environment is refused. Closed for the environment-variable spelling
// only: the same effects through NODE_OPTIONS or node's own flags are P1-02.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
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
  removePacked,
  runChecked,
  startMock,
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
      expect(last.seen.map((s) => s.path)).toEqual(['/probe']);
    }
  } finally {
    removePacked(p);
  }
});

const CHECK = ['config', 'check'];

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

function run(scn: Scenario, set: Record<string, string>, args: readonly string[] = CHECK): Run {
  return runChecked(p, scn, args, { env: scn.env({ set }) });
}

function writeConfig(scn: Scenario, text: string): void {
  mkdirSync(scn.configRoot, { recursive: true });
  chmodSync(scn.configRoot, 0o700);
  writeFileSync(join(scn.configRoot, 'config.yaml'), text);
}

function noValueIn(r: Run, ...values: string[]): void {
  for (const v of values) {
    if (v === '') continue;
    expect(r.stdout, 'stdout holds ' + JSON.stringify(v)).not.toContain(v);
    expect(r.stderr, 'stderr holds ' + JSON.stringify(v)).not.toContain(v);
  }
}

describe('A-11 (env): refused on presence', () => {
  // 1
  it('NODE_TLS_REJECT_UNAUTHORIZED = 0, 1, empty or canary-7f3a: exit 1, env-refused, no value anywhere', () => {
    for (const value of ['0', '1', '', 'canary-7f3a']) {
      const scn = makeScenario(p, 'tls');
      const r = run(scn, { NODE_TLS_REJECT_UNAUTHORIZED: value });
      const out = fail(r);
      expect(out.issues, JSON.stringify(value)).toEqual([
        { path: 'env.NODE_TLS_REJECT_UNAUTHORIZED', code: 'env-refused', message: 'NODE_TLS_REJECT_UNAUTHORIZED is set: unset it, whatever its value' },
      ]);
      noValueIn(r, 'canary-7f3a');
    }
  });

  // 2
  it('NODE_USE_ENV_PROXY = 1, 0 or empty: exit 1, env-refused', () => {
    for (const value of ['1', '0', '']) {
      const scn = makeScenario(p, 'envproxy');
      const out = fail(run(scn, { NODE_USE_ENV_PROXY: value }));
      expect(out.issues, JSON.stringify(value)).toMatchObject([{ path: 'env.NODE_USE_ENV_PROXY', code: 'env-refused' }]);
    }
  });

  // 3
  it('both set: both issues are listed, and neither stdout nor stderr holds a value', () => {
    const scn = makeScenario(p, 'both');
    const r = run(scn, { NODE_TLS_REJECT_UNAUTHORIZED: 'canary-tls-value', NODE_USE_ENV_PROXY: 'canary-proxy-value' });
    const out = fail(r);
    expect(out.issues.map((i) => i.path)).toEqual(['env.NODE_TLS_REJECT_UNAUTHORIZED', 'env.NODE_USE_ENV_PROXY']);
    noValueIn(r, 'canary-tls-value', 'canary-proxy-value');
  });

  // 4
  it('refusal comes before the config: a bad or a good config.yaml changes nothing, only env-refused is reported', () => {
    const bad = makeScenario(p, 'refuse-bad-yaml');
    writeConfig(bad, 'this: [is not\n  valid: yaml: at all\n');
    expect(fail(run(bad, { NODE_TLS_REJECT_UNAUTHORIZED: '0' })).issues.map((i) => i.code)).toEqual(['env-refused']);
    const good = makeScenario(p, 'refuse-good-yaml');
    writeConfig(good, 'ui:\n  theme: dark\n');
    expect(fail(run(good, { NODE_TLS_REJECT_UNAUTHORIZED: '0' })).issues.map((i) => i.code)).toEqual(['env-refused']);
    // Control: without the variable the bad file IS parsed.
    expect(fail(run(bad, {})).issues[0]?.code).toBe('yaml');
    expect(ok(run(good, {})).source).toBe('file');
  });

  it('a refused environment also stops before the roots are looked at (a 0777 data root adds no issue)', () => {
    const scn = makeScenario(p, 'refuse-before-roots');
    mkdirSync(scn.dataRoot);
    chmodSync(scn.dataRoot, 0o777);
    expect(fail(run(scn, { NODE_USE_ENV_PROXY: '1' })).issues.map((i) => i.code)).toEqual(['env-refused']);
  });
});

describe('A-11 (env): marked as ignored', () => {
  // 5
  it('NODE_EXTRA_CA_CERTS=/nonexistent/canary-ca.pem: exit 0, one env-ignored marker naming it, the path not echoed, stderr empty', () => {
    const scn = makeScenario(p, 'extra-ca');
    const r = run(scn, { NODE_EXTRA_CA_CERTS: '/nonexistent/canary-ca.pem' });
    const out = ok(r);
    expect(out.markers).toHaveLength(1);
    expect(out.markers[0]).toMatchObject({ id: 'env-ignored', level: 'red' });
    expect(out.markers[0]?.message.startsWith('NODE_EXTRA_CA_CERTS ')).toBe(true);
    expect(out.markers[0]?.message).toContain('ignored');
    noValueIn(r, 'canary-ca', '/nonexistent');
  });

  // 6 (T-5)
  it('the proxy and CA variables give one marker per table entry under the upper-case name; the proxy points at the live mock, which sees nothing (T-5)', async () => {
    const before = (await mock.report()).requests;
    const proxy = mockUrl.replace('http://', 'http://u:canary-pw@');
    const scn = makeScenario(p, 'markers-all');
    const set = {
      HTTPS_PROXY: proxy,
      https_proxy: proxy,
      HTTP_PROXY: proxy,
      ALL_PROXY: proxy,
      NO_PROXY: proxy,
      SSL_CERT_FILE: '/nonexistent/canary-file.pem',
      SSL_CERT_DIR: '/nonexistent/canary-dir',
      NODE_USE_SYSTEM_CA: '1',
    };
    const r = run(scn, set);
    const out = ok(r);
    const named = out.markers.map((m) => m.message.split(' ')[0]);
    const byName = (a: string | undefined, b: string | undefined): number => (a ?? '').localeCompare(b ?? '');
    const expected = ['ALL_PROXY', 'HTTPS_PROXY', 'HTTP_PROXY', 'NODE_USE_SYSTEM_CA', 'NO_PROXY', 'SSL_CERT_DIR', 'SSL_CERT_FILE'];
    expect(named.slice().sort(byName)).toEqual(expected.sort(byName));
    expect(out.markers.every((m) => m.id === 'env-ignored' && m.message.includes('ignored'))).toBe(true);
    expect(out.markers.filter((m) => m.message.startsWith('HTTPS_PROXY '))).toHaveLength(1);
    noValueIn(r, 'canary-pw', 'canary-file', 'canary-dir', 'https_proxy');
    // Each proxy name alone, lower and mixed case, gives its canonical marker.
    for (const name of ['https_proxy', 'Http_Proxy', 'all_proxy', 'no_proxy']) {
      const one = ok(run(makeScenario(p, 'marker-' + name), { [name]: proxy }));
      expect(one.markers.map((m) => m.message.split(' ')[0])).toEqual([name.toUpperCase()]);
    }
    expect((await mock.report()).requests).toBe(before);
  });

  // 7
  it('a clean environment gives no markers; an unrelated name with control characters is not echoed; a reserved-prefix name is removed and only counted', () => {
    const scn = makeScenario(p, 'clean');
    expect(ok(run(scn, {})).markers).toEqual([]);
    const r = run(scn, { 'ZZ\u001b[31m': '1', HTTP_PROXY_X: 'y', NOT_NODE_ENV: 'z' });
    expect(ok(r).markers).toEqual([]);
    expect(r.stdout + r.stderr).not.toContain('\u001b');
    expect(r.stdout + r.stderr).not.toContain('ZZ');
    // NODE_ENV and a name that only looks like a refused one start with a reserved prefix: the launcher removes them, and
    // the output says how many, not which (they are in no fixed table).
    const prefixed = run(scn, { NODE_ENV: 'x', NODE_TLS_REJECT_UNAUTHORIZED_X: 'z' });
    const markers = ok(prefixed).markers;
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ id: 'env-stripped', level: 'red' });
    expect(markers[0]?.message.startsWith('2 other environment variable(s) with a reserved prefix were set; the launcher removed them')).toBe(true);
    expect(prefixed.stdout + prefixed.stderr).not.toContain('NODE_ENV');
    expect(prefixed.stdout + prefixed.stderr).not.toContain('REJECT_UNAUTHORIZED_X');
    // Even next to a real marker, the odd name stays out.
    const mixed = run(scn, { 'ZZ\u001b[31m': '1', SSL_CERT_FILE: '/x' });
    expect(ok(mixed).markers).toHaveLength(1);
    expect(mixed.stdout + mixed.stderr).not.toContain('ZZ');
  });
});

describe('A-11 (env): the exempt shapes (Q2, T-6)', () => {
  // 8
  it('--version, -V, --help and -h exit 0 with NODE_TLS_REJECT_UNAUTHORIZED=0 set, and with a 0777 data root', () => {
    const scn = makeScenario(p, 'exempt');
    mkdirSync(scn.dataRoot);
    chmodSync(scn.dataRoot, 0o777);
    for (const args of [['--version'], ['-V'], ['--help'], ['-h']]) {
      const r = run(scn, { NODE_TLS_REJECT_UNAUTHORIZED: '0', NODE_USE_ENV_PROXY: '1' }, args);
      expect(r.status, args.join(' ') + ': ' + r.stderr).toBe(0);
      expect(r.stderr).toBe('');
    }
  });

  it('the usage-error path (exit 2) does not refuse either; any real command does', () => {
    const scn = makeScenario(p, 'usage');
    for (const args of [[], ['--frobnicate'], ['config'], ['config', 'check', 'x'], ['--version', 'x']]) {
      const r = run(scn, { NODE_TLS_REJECT_UNAUTHORIZED: '0' }, args);
      expect(r.status, args.join(' ')).toBe(2);
    }
    // Same environment on the one real command: refused.
    expect(fail(run(scn, { NODE_TLS_REJECT_UNAUTHORIZED: '0' })).issues[0]?.code).toBe('env-refused');
  });

  it('the mock provider saw nothing from the binary in this file', async () => {
    const report = await mock.report();
    expect(report.errors).toEqual([]);
    expect(report.seen.map((s) => s.path)).toEqual(['/probe']);
  });
});
