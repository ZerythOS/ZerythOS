// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// T-8: the e2e vitest config picks its files by glob. A typo in that glob would silently drop the security e2e files
// while boot.e2e.ts keeps the job green (passWithNoTests only catches zero files). This test reads the config and
// checks that every test/security/*.e2e.ts, and boot.e2e.ts, matches one of its include patterns.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, matchesGlob, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function includePatterns(): string[] {
  const text = readFileSync(join(ROOT, 'test', 'e2e', 'vitest.config.ts'), 'utf8');
  const m = /include:\s*\[([^\]]*)\]/.exec(text);
  if (m?.[1] === undefined) throw new Error('no include list found in test/e2e/vitest.config.ts');
  const patterns = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1] ?? '');
  if (patterns.length === 0) throw new Error('the include list in test/e2e/vitest.config.ts is empty');
  return patterns;
}

describe('the e2e include list (T-8)', () => {
  const patterns = includePatterns();
  const matches = (file: string): boolean => patterns.some((p) => matchesGlob(file, p));

  it('matches boot.e2e.ts and every test/security/*.e2e.ts on disk', () => {
    const security = readdirSync(join(ROOT, 'test', 'security')).filter((f) => f.endsWith('.e2e.ts'));
    expect(security.length).toBeGreaterThanOrEqual(3);
    for (const f of security) expect(matches('test/security/' + f), f).toBe(true);
    expect(matches('test/e2e/boot.e2e.ts')).toBe(true);
  });

  it('the three P1-01 security files exist, by name', () => {
    const security = readdirSync(join(ROOT, 'test', 'security'));
    for (const f of ['A-11-env-refuse.e2e.ts', 'A-13-config-root.e2e.ts', 'A-17a-root-modes.e2e.ts']) expect(security, f).toContain(f);
  });

  it('does not pick up unit tests or files elsewhere (each file runs in one job)', () => {
    expect(matches('test/security/x.test.ts')).toBe(false);
    expect(matches('test/cli/cli.test.ts')).toBe(false);
    expect(matches('test/other/y.e2e.ts')).toBe(false);
  });

  it('the matcher is not vacuous: a typo in a directory name would not match', () => {
    expect(matches('test/securty/A-11-env-refuse.e2e.ts')).toBe(false);
  });
});
