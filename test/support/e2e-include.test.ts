// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// The three vitest configs pick their files by glob (unit: vitest.config.ts, e2e: test/e2e/vitest.config.ts, security:
// test/security/vitest.config.ts). A typo in one glob would silently drop a test file from CI while the rest stays
// green (passWithNoTests only catches zero files), and a file matched twice would run in two jobs. This test reads the
// three configs and checks that every `*.test.ts` and `*.e2e.ts` under test/ is matched by exactly one of them, and that
// the security files and boot.e2e.ts are where the jobs expect them (T-8).
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, matchesGlob, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const CONFIGS = {
  unit: 'vitest.config.ts',
  e2e: 'test/e2e/vitest.config.ts',
  security: 'test/security/vitest.config.ts',
} as const;

type Job = keyof typeof CONFIGS;
const JOBS: readonly Job[] = ['unit', 'e2e', 'security'];

function list(text: string, key: 'include' | 'exclude', file: string): string[] {
  const m = new RegExp(key + ':\\s*\\[([^\\]]*)\\]').exec(text);
  if (m?.[1] === undefined) return [];
  const patterns = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1] ?? '');
  if (key === 'include' && patterns.length === 0) throw new Error('the include list in ' + file + ' is empty');
  return patterns;
}

function patternsOf(job: Job): { include: string[]; exclude: string[] } {
  const text = readFileSync(join(ROOT, CONFIGS[job]), 'utf8');
  return { include: list(text, 'include', CONFIGS[job]), exclude: list(text, 'exclude', CONFIGS[job]) };
}

function matches(job: Job, file: string): boolean {
  const { include, exclude } = patternsOf(job);
  return include.some((p) => matchesGlob(file, p)) && !exclude.some((p) => matchesGlob(file, p));
}

function testFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const path = dir + '/' + e.name;
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || path === 'test/arch-lint-fixtures') continue;
      testFiles(path, out);
    } else if (/\.(test|e2e)\.ts$/.test(e.name)) {
      out.push(path);
    }
  }
  return out.sort();
}

describe('every test file runs in exactly one job (T-8)', () => {
  const files = testFiles('test');

  it('finds the test files at all', () => {
    expect(files.length).toBeGreaterThan(30);
    expect(files).toContain('test/e2e/boot.e2e.ts');
    expect(files).toContain('test/security/L-1-node-contract.test.ts');
    expect(files).toContain('test/cli/cli.test.ts');
  });

  it('each *.test.ts and *.e2e.ts is matched by exactly one of the unit, e2e and security configs', () => {
    const wrong: string[] = [];
    for (const f of files) {
      const jobs = JOBS.filter((j) => matches(j, f));
      if (jobs.length !== 1) wrong.push(f + ' -> [' + jobs.join(', ') + ']');
    }
    expect(wrong).toEqual([]);
  });

  it('boot.e2e.ts is the e2e job and nothing else is; every file under test/security is the security job', () => {
    expect(files.filter((f) => matches('e2e', f))).toEqual(['test/e2e/boot.e2e.ts']);
    const security = files.filter((f) => f.startsWith('test/security/'));
    expect(security.length).toBeGreaterThanOrEqual(9);
    for (const f of security) expect(matches('security', f), f).toBe(true);
    for (const f of files.filter((x) => !x.startsWith('test/security/'))) expect(matches('security', f), f).toBe(false);
  });

  it('the nine security files named in the design exist, by name', () => {
    const names = readdirSync(join(ROOT, 'test', 'security')).sort();
    for (const f of [
      'A-11-env-refuse.e2e.ts',
      'A-13-config-root.e2e.ts',
      'A-17a-root-modes.e2e.ts',
      'L-1-node-contract.test.ts',
      'L-1-permission.e2e.ts',
      'L-2-bundle-allowlist.test.ts',
      'L-4-launcher-env.e2e.ts',
      'L-4-launcher-mechanics.e2e.ts',
      'L-5-root-grants.e2e.ts',
    ]) {
      expect(names, f).toContain(f);
    }
  });

  it('the unit job excludes test/security and picks up no e2e file', () => {
    expect(patternsOf('unit').exclude).toContain('test/security/**');
    expect(matches('unit', 'test/e2e/boot.e2e.ts')).toBe(false);
    expect(matches('unit', 'test/security/L-1-node-contract.test.ts')).toBe(false);
    expect(matches('unit', 'test/cli/cli.test.ts')).toBe(true);
  });

  it('the matcher is not vacuous: a typo in a directory name matches no job', () => {
    for (const job of JOBS) {
      expect(matches(job, 'test/securty/A-11-env-refuse.e2e.ts'), job).toBe(false);
      expect(matches(job, 'test/other/y.e2e.ts'), job).toBe(false);
    }
    expect(relative(ROOT, join(ROOT, 'test'))).toBe('test');
  });
});
