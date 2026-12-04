// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConfigSchema, safetyKeys, urlProblem } from '../../src/config/index.ts';
import { visitSchema } from '../../src/config/schema.ts';

describe('schema shape rules', () => {
  it('every object is strict, every string and array has a maximum, no unbounded types', () => {
    const problems: string[] = [];
    visitSchema(ConfigSchema, ({ path, schema }) => {
      if (schema instanceof z.ZodObject && schema._zod.def.catchall?._zod.def.type !== 'never') {
        problems.push(path + ': object is not strict');
      }
      if (schema instanceof z.ZodString && schema.maxLength === null) problems.push(path + ': string without max');
      if (schema instanceof z.ZodArray && !schema._zod.def.checks?.some((c) => c._zod.def.check === 'max_length')) {
        problems.push(path + ': array without max');
      }
      if (schema instanceof z.ZodNumber && (schema.minValue === null || schema.maxValue === null)) {
        problems.push(path + ': number without bounds');
      }
      return undefined;
    });
    expect(problems).toEqual([]);
  });

  it('safety-relevant keys are exactly the expected set (B-1)', () => {
    expect(safetyKeys()).toEqual(['hooks', 'layers', 'net.egressAllowlist', 'net.proxy', 'providers', 'safety']);
  });

  it('ui and version are not safety keys', () => {
    expect(safetyKeys()).not.toContain('ui');
    expect(safetyKeys()).not.toContain('version');
  });
});

describe('defaults', () => {
  it('an empty object gives the full default config, with the safe switches on', () => {
    expect(ConfigSchema.parse({})).toEqual({
      version: 1,
      providers: [],
      net: { egressAllowlist: [] },
      hooks: [],
      layers: [],
      safety: { denyBlock: true, hardBlock: true, secretPatternScan: 'warn', defaultOverrides: [] },
      ui: { theme: 'auto', showTimestamps: false },
    });
  });

  it('defaults are fresh objects each time (no shared mutable state)', () => {
    const a = ConfigSchema.parse({});
    const b = ConfigSchema.parse({});
    a.providers.push({ id: 'x', kind: 'openai-chat', baseURL: 'https://example.com', prices: [] });
    a.net.egressAllowlist.push('example.com');
    a.safety.denyBlock = false;
    expect(b.providers).toEqual([]);
    expect(b.net.egressAllowlist).toEqual([]);
    expect(b.safety.denyBlock).toBe(true);
  });
});

describe('url rules (A-11, A-14)', () => {
  it.each([
    ['https://api.example.com/v1', false],
    ['http://127.0.0.1:8080', false],
    ['http://localhost:11434/v1', false],
    ['http://[::1]:9000/', false],
    ['https://api.example.com/v1?version=2', false],
  ])('accepts %s', (u) => {
    expect(urlProblem(u, { httpsOnly: false })).toBeUndefined();
  });

  it.each([
    'http://api.example.com/v1',
    'ftp://example.com/',
    'https://user:pass@example.com/',
    'https://user@example.com/',
    'https://example.com/v1?key=abc',
    'https://example.com/v1?API_KEY=abc',
    'https://example.com/#frag',
    'example.com',
    '',
  ])('rejects %s', (u) => {
    expect(urlProblem(u, { httpsOnly: false })).toBeDefined();
  });

  it('httpsOnly refuses even loopback http', () => {
    expect(urlProblem('http://127.0.0.1/', { httpsOnly: true })).toBeDefined();
  });
});

describe('field rules', () => {
  const provider = { id: 'p', kind: 'openai-chat', baseURL: 'https://example.com' };
  const parse = (v: unknown): boolean => ConfigSchema.safeParse(v).success;

  it('keys cannot be put in config: a provider takes keyName only', () => {
    expect(parse({ providers: [{ ...provider, keyName: 'MY_KEY' }] })).toBe(true);
    expect(parse({ providers: [{ ...provider, apiKey: 'sk-fake' }] })).toBe(false);
  });

  it('duplicate ids are rejected', () => {
    expect(parse({ providers: [provider, provider] })).toBe(false);
  });

  it('hook commands are file names, not paths', () => {
    const hook = { id: 'h', event: 'pre-tool', command: 'ok.sh' };
    expect(parse({ hooks: [hook] })).toBe(true);
    for (const command of ['../evil.sh', '/bin/sh', 'a/b.sh', '.hidden', '']) {
      expect(parse({ hooks: [{ ...hook, command }] }), command).toBe(false);
    }
  });

  it('a hook fails closed unless told otherwise, and the timeout is bounded', () => {
    const r = ConfigSchema.parse({ hooks: [{ id: 'h', event: 'pre-tool', command: 'ok.sh' }] });
    expect(r.hooks[0]?.failMode).toBe('closed');
    expect(r.hooks[0]?.timeoutMs).toBe(5000);
    expect(parse({ hooks: [{ id: 'h', event: 'pre-tool', command: 'ok.sh', timeoutMs: 600_000 }] })).toBe(false);
  });

  it('prices: no negatives, no infinity, a real date', () => {
    const price = { model: 'm', input: 1, output: 2, source: 'https://example.com/p', asOf: '2026-12-01' };
    const withPrice = (p: object): unknown => ({ providers: [{ ...provider, prices: [p] }] });
    expect(parse(withPrice(price))).toBe(true);
    expect(parse(withPrice({ ...price, input: -1 }))).toBe(false);
    expect(parse(withPrice({ ...price, output: Infinity }))).toBe(false);
    expect(parse(withPrice({ ...price, asOf: '2026-02-30' }))).toBe(false);
    expect(parse(withPrice({ ...price, source: 'http://example.com/p' }))).toBe(false);
  });
});
