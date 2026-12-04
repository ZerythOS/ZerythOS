// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import fc from 'fast-check';
import { stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import { ConfigSchema, parseConfigText } from '../../src/config/index.ts';

const id = fc.stringMatching(/^[a-z][a-z0-9_-]{0,15}$/);
const fileName = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,15}$/);
const money = fc.integer({ min: 0, max: 100_000_000 }).map((n) => n / 100);
const date = fc
  .date({ min: new Date('2020-01-01T00:00:00Z'), max: new Date('2035-12-31T00:00:00Z'), noInvalidDate: true })
  .map((d) => d.toISOString().slice(0, 10));

/** Unique-by-id array of at most 4 items. */
function withIds<T extends { id: string }>(item: fc.Arbitrary<T>): fc.Arbitrary<T[]> {
  return fc.uniqueArray(item, { maxLength: 4, selector: (x) => x.id });
}

const price = fc.record(
  {
    model: fc.string({ minLength: 1, maxLength: 24 }),
    input: money,
    output: money,
    cacheRead: money,
    cacheWrite5m: money,
    cacheWrite1h: money,
    source: fc.webUrl({ validSchemes: ['https'] }),
    asOf: date,
  },
  { requiredKeys: ['model', 'input', 'output', 'source', 'asOf'] },
);

const provider = fc.record(
  {
    id,
    kind: fc.constantFrom('anthropic-messages', 'openai-responses', 'openai-chat'),
    baseURL: fc.oneof(
      fc.webUrl({ validSchemes: ['https'] }),
      fc.constantFrom('http://127.0.0.1:11434/v1', 'http://localhost:8080', 'http://[::1]:9000/v1'),
    ),
    keyName: fc.stringMatching(/^[A-Za-z][A-Za-z0-9_.-]{0,15}$/),
    prices: fc.array(price, { maxLength: 3 }),
  },
  { requiredKeys: ['id', 'kind', 'baseURL'] },
);

const hook = fc.record(
  {
    id,
    event: fc.constant('pre-tool'),
    command: fileName,
    timeoutMs: fc.integer({ min: 100, max: 60_000 }),
    failMode: fc.constantFrom('closed', 'open'),
  },
  { requiredKeys: ['id', 'event', 'command'] },
);

const layer = fc.record({ id, command: fileName });

const override = fc.record({
  toolClass: fc.constantFrom('read', 'write', 'shell', 'mcp'),
  where: fc.constantFrom('inside', 'outside', 'headless'),
  verdict: fc.constantFrom('allow', 'ask', 'deny'),
});

const validConfig = fc.record(
  {
    version: fc.constant(1),
    providers: withIds(provider),
    net: fc.record(
      {
        proxy: fc.constantFrom('https://proxy.example.com:3128', 'http://127.0.0.1:3128'),
        egressAllowlist: fc.array(fc.domain(), { maxLength: 5 }),
      },
      { requiredKeys: [] },
    ),
    hooks: withIds(hook),
    layers: withIds(layer),
    safety: fc.record(
      {
        denyBlock: fc.boolean(),
        hardBlock: fc.boolean(),
        secretPatternScan: fc.constantFrom('warn', 'block'),
        defaultOverrides: fc.array(override, { maxLength: 4 }),
      },
      { requiredKeys: [] },
    ),
    ui: fc.record(
      { theme: fc.constantFrom('auto', 'light', 'dark'), showTimestamps: fc.boolean() },
      { requiredKeys: [] },
    ),
  },
  { requiredKeys: [] },
);

describe('property: valid configs round-trip', () => {
  it('every generated config parses, and parsing the result again changes nothing', () => {
    fc.assert(
      fc.property(validConfig, (input) => {
        const first = ConfigSchema.parse(input);
        expect(ConfigSchema.parse(first)).toEqual(first);
      }),
    );
  });

  it('dumping a parsed config to YAML and loading it back gives the same config', () => {
    fc.assert(
      fc.property(validConfig, (input) => {
        const first = ConfigSchema.parse(input);
        const back = parseConfigText(stringify(first, { aliasDuplicateObjects: false }));
        if (!back.ok) throw new Error(JSON.stringify(back.issues));
        expect(back.config).toEqual(first);
      }),
    );
  });

  it('adding any unknown key to a valid config makes it fail', () => {
    const known = new Set(Object.keys(ConfigSchema.shape));
    fc.assert(
      fc.property(validConfig, fc.string({ minLength: 1, maxLength: 12 }).filter((k) => !known.has(k)), (input, key) => {
        expect(ConfigSchema.safeParse({ ...input, [key]: 1 }).success).toBe(false);
      }),
    );
  });
});
