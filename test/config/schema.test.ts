// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CONFIG_ISSUE_CODES, ConfigSchema, safetyKeys, urlProblem } from '../../src/config/index.ts';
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

  it('safety-relevant keys are exactly the expected set (B-1): the net section and workspace are flagged whole', () => {
    expect(safetyKeys()).toEqual(['budget', 'calls', 'hooks', 'layers', 'net', 'providers', 'safety', 'workspace']);
  });

  // T6 (B-3): a flagged-set test is blind to a new key that nobody flagged. This pins the COMPLETE list of key paths, and
  // classifies each one, so adding any key fails here until someone decides whether it is safety-relevant.
  it('T6: the complete key-path list is pinned, and every path is classified as safety or not', () => {
    const NOT_SAFETY = ['', 'ui', 'ui.showTimestamps', 'ui.theme', 'version'];
    const SAFETY = [
      'budget',
    'budget.day',
    'budget.month',
    'budget.session',
    'calls',
    'calls.compact',
    'calls.compact.contextTokens',
    'calls.compact.maxOutputTokens',
    'calls.compact.model',
    'calls.compact.provider',
    'calls.title',
    'calls.title.contextTokens',
    'calls.title.maxOutputTokens',
    'calls.title.model',
    'calls.title.provider',
    'calls.turn',
    'calls.turn.contextTokens',
    'calls.turn.maxOutputTokens',
    'calls.turn.model',
    'calls.turn.provider',
    'hooks',
    'hooks[]',
    'hooks[].command',
    'hooks[].event',
    'hooks[].failMode',
    'hooks[].id',
    'hooks[].timeoutMs',
    'layers',
    'layers[]',
    'layers[].command',
    'layers[].id',
    'net',
    'net.caFile',
    'net.egressAllowlist',
    'net.egressAllowlist[]',
    'net.maxBodyBytes',
    'net.proxy',
    'providers',
    'providers[]',
    'providers[].baseURL',
    'providers[].id',
    'providers[].keyName',
    'providers[].kind',
    'providers[].prices',
    'providers[].prices[]',
    'providers[].prices[].asOf',
    'providers[].prices[].cacheRead',
    'providers[].prices[].cacheWrite1h',
    'providers[].prices[].cacheWrite5m',
    'providers[].prices[].input',
    'providers[].prices[].model',
    'providers[].prices[].output',
    'providers[].prices[].source',
    'providers[].prices[].tiers',
    'providers[].prices[].tiers[]',
    'providers[].prices[].tiers[].aboveInputTokens',
    'providers[].prices[].tiers[].cacheRead',
    'providers[].prices[].tiers[].cacheWrite1h',
    'providers[].prices[].tiers[].cacheWrite5m',
    'providers[].prices[].tiers[].input',
    'providers[].prices[].tiers[].output',
    'safety',
    'safety.defaultOverrides',
    'safety.defaultOverrides[]',
    'safety.defaultOverrides[].toolClass',
    'safety.defaultOverrides[].verdict',
    'safety.defaultOverrides[].where',
    'safety.denyBlock',
    'safety.hardBlock',
    'safety.secretPatternScan',
    'workspace',
    ];
    const seen = new Set<string>();
    visitSchema(ConfigSchema, ({ path }) => {
      seen.add(path);
      return undefined;
    });
    expect([...seen].sort()).toEqual([...NOT_SAFETY, ...SAFETY].sort());
    const flagged = safetyKeys();
    const underFlagged = (path: string): boolean => flagged.some((k) => path === k || path.startsWith(k + '.') || path.startsWith(k + '['));
    for (const path of seen) expect(underFlagged(path), path).toBe(SAFETY.includes(path));
    // Everything under net and workspace is safety, whatever is added there later.
    expect(SAFETY.filter((p) => p.startsWith('net') || p.startsWith('workspace')).length).toBeGreaterThan(0);
    expect(NOT_SAFETY.some((p) => p.startsWith('net') || p.startsWith('workspace'))).toBe(false);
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
      net: { egressAllowlist: [], maxBodyBytes: 33_554_432 },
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

  it('there is no default for calls, budget, workspace, caFile or proxy', () => {
    const c = ConfigSchema.parse({});
    for (const key of ['calls', 'budget', 'workspace']) expect(key in c, key).toBe(false);
    expect('caFile' in c.net).toBe(false);
    expect(c.net.maxBodyBytes).toBe(33_554_432);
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

// What the schema reports for a config, as the named code (params.code) or the zod code. The output code is proved in
// load.test.ts (B-2): a schema-level test passes on a broken mapping.
function reported(cfg: unknown): Array<{ path: string; code: string }> {
  const r = ConfigSchema.safeParse(cfg);
  if (r.success) return [];
  return r.error.issues.map((i) => {
    const params: unknown = 'params' in i ? i.params : undefined;
    const named = typeof params === 'object' && params !== null && 'code' in params && typeof params.code === 'string' ? params.code : i.code;
    return { path: i.path.join('.'), code: named };
  });
}

const PROVIDER = { id: 'p', kind: 'openai-chat', baseURL: 'https://example.com' };
const PIN = { provider: 'p', model: 'model-a', maxOutputTokens: 4096, contextTokens: 200_000 };
const withPin = (pin: object): unknown => ({ providers: [PROVIDER], calls: { turn: pin } });
const PRICE = { model: 'm', input: 1, output: 2, source: 'https://example.com/p', asOf: '2026-12-01' };
const withPrice = (price: object): unknown => ({ providers: [{ ...PROVIDER, prices: [{ ...PRICE, ...price }] }] });

describe('workspace (B-4): any value is refused, reserved for P2', () => {
  it.each([[{ roots: ['/tmp/x'] }], [{}], [1], ['text'], [null], [[]], [{ other: 1 }]])('workspace: %j is unsupported', (value) => {
    const got = reported({ workspace: value });
    expect(got).toHaveLength(1);
    expect(got[0]?.code).toBe('unsupported');
    expect(got[0]?.path).toBe(typeof value === 'object' && value !== null && !Array.isArray(value) && 'roots' in value ? 'workspace.roots' : 'workspace');
  });

  it('the message says supported from P2 and echoes no value', () => {
    const r = ConfigSchema.safeParse({ workspace: { roots: ['/canary/secret-value'] } });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).not.toContain('canary');
    expect(r.error?.issues[0]?.message).toContain('supported from P2');
  });

  it('an absent workspace is fine', () => {
    expect(ConfigSchema.safeParse({}).success).toBe(true);
  });
});

describe('calls pins', () => {
  it('a valid pin on each class loads; all classes are optional', () => {
    const r = ConfigSchema.parse({ providers: [PROVIDER], calls: { turn: PIN, compact: PIN, title: PIN } });
    expect(r.calls?.turn?.maxOutputTokens).toBe(4096);
    expect(ConfigSchema.safeParse({ providers: [PROVIDER], calls: {} }).success).toBe(true);
  });

  it('an unknown class key is rejected (strict)', () => {
    expect(ConfigSchema.safeParse({ providers: [PROVIDER], calls: { layer: PIN } }).success).toBe(false);
  });

  it('a provider that is not configured is unknown-provider, at calls.<class>.provider', () => {
    expect(reported({ providers: [PROVIDER], calls: { compact: { ...PIN, provider: 'other' } } })).toEqual([{ path: 'calls.compact.provider', code: 'unknown-provider' }]);
    expect(reported({ calls: { turn: PIN } })).toEqual([{ path: 'calls.turn.provider', code: 'unknown-provider' }]);
  });

  it('bounds: maxOutputTokens 1..1_000_000, contextTokens 1_024..10_000_000, integers', () => {
    const ok = (over: object): boolean => ConfigSchema.safeParse(withPin({ ...PIN, ...over })).success;
    expect(ok({ maxOutputTokens: 1, contextTokens: 1_024 })).toBe(true);
    expect(ok({ maxOutputTokens: 0 })).toBe(false);
    expect(ok({ maxOutputTokens: 1_000_000, contextTokens: 10_000_000 })).toBe(true);
    expect(ok({ maxOutputTokens: 1_000_001 })).toBe(false);
    expect(ok({ contextTokens: 1_023, maxOutputTokens: 1 })).toBe(false);
    expect(ok({ contextTokens: 10_000_001 })).toBe(false);
    expect(ok({ maxOutputTokens: 1.5 })).toBe(false);
    expect(ok({ contextTokens: Number.NaN })).toBe(false);
  });

  it('maxOutputTokens must be smaller than contextTokens', () => {
    expect(reported(withPin({ ...PIN, maxOutputTokens: 8192, contextTokens: 8192 }))).toEqual([{ path: 'calls.turn.maxOutputTokens', code: 'pin-output-exceeds-context' }]);
    expect(reported(withPin({ ...PIN, maxOutputTokens: 8191, contextTokens: 8192 }))).toEqual([]);
    expect(reported(withPin({ ...PIN, maxOutputTokens: 9000, contextTokens: 8192 }))).toEqual([{ path: 'calls.turn.maxOutputTokens', code: 'pin-output-exceeds-context' }]);
  });

  it('the model id is printable ASCII without spaces, 1..128, and a pin has no extra keys', () => {
    const ok = (over: object): boolean => ConfigSchema.safeParse(withPin({ ...PIN, ...over })).success;
    expect(ok({ model: 'a'.repeat(128) })).toBe(true);
    for (const model of ['', 'a'.repeat(129), 'has space', 'tab\t', 'caf\u00e9', 'x\u001b[31m']) expect(ok({ model }), JSON.stringify(model)).toBe(false);
    expect(ok({ extra: 1 })).toBe(false);
    expect(ok({ provider: 'Bad Id' })).toBe(false);
  });
});

describe('budget and net.maxBodyBytes', () => {
  const ok = (cfg: unknown): boolean => ConfigSchema.safeParse(cfg).success;

  it('budget caps are finite numbers in 0..1_000_000, and 0 is allowed (every call stops)', () => {
    expect(ok({ budget: { session: 0, day: 5, month: 1_000_000 } })).toBe(true);
    expect(ok({ budget: {} })).toBe(true);
    for (const bad of [-0.01, -1, Number.NaN, Infinity, -Infinity, 1_000_000.01, 1e9]) {
      for (const scope of ['session', 'day', 'month']) expect(ok({ budget: { [scope]: bad } }), scope + ' ' + String(bad)).toBe(false);
    }
    expect(ok({ budget: { week: 1 } })).toBe(false);
    expect(ok({ budget: { day: '5' } })).toBe(false);
  });

  it('maxBodyBytes defaults to 32 MiB and is an integer in 1 MiB..128 MiB', () => {
    expect(ConfigSchema.parse({}).net.maxBodyBytes).toBe(33_554_432);
    expect(ok({ net: { maxBodyBytes: 1_048_576 } })).toBe(true);
    expect(ok({ net: { maxBodyBytes: 134_217_728 } })).toBe(true);
    for (const bad of [1_048_575, 134_217_729, 0, -1, 1.5, Number.NaN, Infinity]) expect(ok({ net: { maxBodyBytes: bad } }), String(bad)).toBe(false);
  });
});

describe('net.caFile', () => {
  const ok = (caFile: unknown): boolean => ConfigSchema.safeParse({ net: { caFile } }).success;

  it('an absolute path of 1..4096 characters is accepted; it is optional', () => {
    expect(ok('/etc/ssl/corp-ca.pem')).toBe(true);
    expect(ok('/' + 'a'.repeat(4095))).toBe(true);
    expect(ConfigSchema.safeParse({ net: {} }).success).toBe(true);
  });

  it('relative, empty, control characters, NUL and over-length paths are refused', () => {
    for (const bad of ['ca.pem', './ca.pem', '~/ca.pem', '', '/a\u0000b', '/a\nb', '/a\u001bb', '/a\u007fb', '/a\u0085b', '/' + 'a'.repeat(4096), 7]) {
      expect(ok(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('price tiers', () => {
  const tier = (above: number, over: object = {}): object => ({ aboveInputTokens: above, input: 6, output: 22, ...over });

  it('a valid ascending tier list loads; tiers are optional, max 4', () => {
    expect(reported(withPrice({ tiers: [tier(200_000), tier(500_000), tier(1_000_000)] }))).toEqual([]);
    expect(reported(withPrice({}))).toEqual([]);
    expect(reported(withPrice({ tiers: [] }))).toEqual([]);
    expect(reported(withPrice({ tiers: [tier(1), tier(2), tier(3), tier(4)] }))).toEqual([]);
    expect(ConfigSchema.safeParse(withPrice({ tiers: [tier(1), tier(2), tier(3), tier(4), tier(5)] })).success).toBe(false);
  });

  it('thresholds must ascend strictly: an equal or lower one is tiers-not-ascending', () => {
    expect(reported(withPrice({ tiers: [tier(200_000), tier(200_000)] }))).toEqual([{ path: 'providers.0.prices.0.tiers.1.aboveInputTokens', code: 'tiers-not-ascending' }]);
    expect(reported(withPrice({ tiers: [tier(500_000), tier(200_000)] }))).toEqual([{ path: 'providers.0.prices.0.tiers.1.aboveInputTokens', code: 'tiers-not-ascending' }]);
  });

  it('aboveInputTokens is an integer in 1..10_000_000; prices are not negative or infinite', () => {
    const ok = (t: object): boolean => ConfigSchema.safeParse(withPrice({ tiers: [t] })).success;
    expect(ok(tier(1))).toBe(true);
    expect(ok(tier(10_000_000))).toBe(true);
    for (const bad of [0, -1, 10_000_001, 1.5, Number.NaN]) expect(ok(tier(bad)), String(bad)).toBe(false);
    expect(ok(tier(5, { input: -1 }))).toBe(false);
    expect(ok(tier(5, { output: Infinity }))).toBe(false);
    expect(ok(tier(5, { cacheRead: -0.1 }))).toBe(false);
    expect(ok(tier(5, { extra: 1 }))).toBe(false);
  });

  it('a cache price on the base price must be on every tier (no fallback to the base rate)', () => {
    for (const field of ['cacheRead', 'cacheWrite5m', 'cacheWrite1h']) {
      expect(reported(withPrice({ [field]: 0.3, tiers: [tier(100, { [field]: 0.6 }), tier(200)] }))).toEqual([
        { path: 'providers.0.prices.0.tiers.1.' + field, code: 'tier-missing-field' },
      ]);
      expect(reported(withPrice({ [field]: 0.3, tiers: [tier(100, { [field]: 0.6 })] })), field).toEqual([]);
    }
    // A tier may carry a cache price the base does not have (nothing is under-priced by it).
    expect(reported(withPrice({ tiers: [tier(100, { cacheRead: 0.6 })] }))).toEqual([]);
  });
});

describe('named issue codes', () => {
  it('CONFIG_ISSUE_CODES is the closed set the brief fixes', () => {
    expect([...CONFIG_ISSUE_CODES]).toEqual(['unknown-provider', 'unsupported', 'pin-output-exceeds-context', 'tiers-not-ascending', 'tier-missing-field']);
  });
});
