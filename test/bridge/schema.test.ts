// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AgentIdSchema,
  BOUNDED_JSON_META,
  ERROR_CODES,
  ErrorSchema,
  EventSchema,
  EventTypeSchema,
  IdSchema,
  JSON_LIMITS,
  JsonValueSchema,
  MAX_AGENT_ID_CHARS,
  MAX_ERROR_MESSAGE_CHARS,
  MAX_ID_CHARS,
  MAX_NAME_CHARS,
  MethodSchema,
  PROTOCOL_VERSION,
  RequestSchema,
  ResponseSchema,
  checkJsonValue,
  utf8Length,
} from '../../src/bridge/index.ts';

/** Walk a Bridge schema; report every node that breaks the shape rules (A-23, strict objects). */
function shapeProblems(schema: z.core.$ZodType, path: string, out: string[]): void {
  if (schema === JsonValueSchema) return; // the bounded JSON value: checked by checkJsonValue below
  if (schema instanceof z.ZodCustom) {
    out.push(path + ': custom schema other than the bounded JSON value');
    return;
  }
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    shapeProblems(schema.unwrap(), path, out);
  } else if (schema instanceof z.ZodUnion) {
    const options: readonly z.core.$ZodType[] = schema.options;
    options.forEach((o, i) => {
      shapeProblems(o, path + '|' + String(i), out);
    });
  } else if (schema instanceof z.ZodObject) {
    if (schema._zod.def.catchall?._zod.def.type !== 'never') out.push(path + ': object is not strict');
    const shape: Readonly<Record<string, z.core.$ZodType>> = schema.shape;
    for (const [k, child] of Object.entries(shape)) shapeProblems(child, path + '.' + k, out);
  } else if (schema instanceof z.ZodArray) {
    if (!schema._zod.def.checks?.some((c) => c._zod.def.check === 'max_length')) out.push(path + ': array without max');
    shapeProblems(schema.element, path + '[]', out);
  } else if (schema instanceof z.ZodString) {
    if (schema.maxLength === null) out.push(path + ': string without max');
  } else if (schema instanceof z.ZodNumber) {
    if (schema.minValue === null || schema.maxValue === null) out.push(path + ': number without bounds');
  } else if (!(schema instanceof z.ZodLiteral || schema instanceof z.ZodEnum)) {
    out.push(path + ': unsupported node ' + schema._zod.def.type);
  }
}

const base = { v: PROTOCOL_VERSION, id: 'r1', method: 'session.list', params: null };
const event = { v: PROTOCOL_VERSION, seq: 0, agentId: 'a1', type: 'model.response', data: {} };

describe('bridge schemas: shape rules (A-23)', () => {
  it('every object is strict, every string and array is capped, numbers are bounded', () => {
    const problems: string[] = [];
    for (const [name, s] of Object.entries({ RequestSchema, ResponseSchema, EventSchema })) shapeProblems(s, name, problems);
    expect(problems).toEqual([]);
  });

  it('the bounded JSON value schema is marked and registered', () => {
    expect(z.globalRegistry.get(JsonValueSchema)?.[BOUNDED_JSON_META]).toBe(true);
  });

  it('the envelopes have exactly the specified keys (no identity, sender or channel field: I9, A-21)', () => {
    expect(Object.keys(RequestSchema.shape)).toEqual(['v', 'id', 'method', 'agentId', 'params']);
    expect(Object.keys(EventSchema.shape)).toEqual(['v', 'seq', 'agentId', 'type', 'data']);
    expect(ResponseSchema.options.map((o) => Object.keys(o.shape))).toEqual([
      ['v', 'id', 'ok', 'result'],
      ['v', 'id', 'ok', 'error'],
    ]);
  });
});

describe('bridge schemas: Request', () => {
  it('accepts a minimal request, with and without agentId', () => {
    expect(RequestSchema.parse(base)).toEqual(base);
    expect(RequestSchema.parse({ ...base, agentId: 'agent-1' })).toEqual({ ...base, agentId: 'agent-1' });
  });

  it.each(['channel', 'from', 'sender', 'role', 'agentRef', 'callerId', 'parentId', 'x'])(
    'rejects an unknown envelope key: %s',
    (key) => {
      expect(RequestSchema.safeParse({ ...base, [key]: 'operator' }).success).toBe(false);
    },
  );

  it('rejects another protocol version, also as a string or float', () => {
    for (const v of [0, 2, '1', 1.5, null]) expect(RequestSchema.safeParse({ ...base, v }).success).toBe(false);
    const { v: _v, ...noVersion } = base;
    expect(RequestSchema.safeParse(noVersion).success).toBe(false);
  });

  it('requires params (null is a value, a missing key is not)', () => {
    const { params: _p, ...noParams } = base;
    expect(RequestSchema.safeParse(noParams).success).toBe(false);
  });

  it('caps id, agentId and method at their maxima', () => {
    expect(RequestSchema.safeParse({ ...base, id: 'i'.repeat(MAX_ID_CHARS) }).success).toBe(true);
    expect(RequestSchema.safeParse({ ...base, id: 'i'.repeat(MAX_ID_CHARS + 1) }).success).toBe(false);
    expect(RequestSchema.safeParse({ ...base, agentId: 'a'.repeat(MAX_AGENT_ID_CHARS) }).success).toBe(true);
    expect(RequestSchema.safeParse({ ...base, agentId: 'a'.repeat(MAX_AGENT_ID_CHARS + 1) }).success).toBe(false);
    expect(RequestSchema.safeParse({ ...base, method: 'm'.repeat(MAX_NAME_CHARS) }).success).toBe(true);
    expect(RequestSchema.safeParse({ ...base, method: 'm'.repeat(MAX_NAME_CHARS + 1) }).success).toBe(false);
  });

  it.each(['', ' r1', 'r 1', 'r1\n', 'r/1', 'é'])('rejects id %j', (id) => {
    expect(RequestSchema.safeParse({ ...base, id }).success).toBe(false);
  });

  it.each(['', 'Session', 'session.', '.list', 'session..list', 'session-list', 'session/list', '1x'])(
    'rejects method %j',
    (method) => {
      expect(RequestSchema.safeParse({ ...base, method }).success).toBe(false);
    },
  );
});

describe('bridge schemas: a length cap stops validation before the pattern runs', () => {
  // zod 4 keeps running a string's checks after .max() fails unless that check aborts. The NAME
  // pattern on a multi-MB string makes V8's regexp engine throw RangeError, so an oversize name inside
  // a legal frame used to escape as a thrown error instead of a too_big issue.
  // 8,000,000 characters each: far over every cap, inside the 8 MiB frame. The token one also breaks the
  // id pattern, so a pattern issue next to too_big would show that validation went on.
  const hugeName = 'a.'.repeat(4_000_000);
  const hugeToken = 'a/'.repeat(4_000_000);

  it.each([
    ['MethodSchema', MethodSchema, hugeName],
    ['EventTypeSchema', EventTypeSchema, hugeName],
    ['IdSchema', IdSchema, hugeToken],
    ['AgentIdSchema', AgentIdSchema, hugeToken],
  ])('%s reports only too_big for a multi-MB string and never throws', (_name, schema, huge) => {
    let codes: string[] | undefined;
    expect(() => {
      codes = schema.safeParse(huge).error?.issues.map((i) => i.code);
    }).not.toThrow();
    expect(codes).toEqual(['too_big']);
  });

  it('a name at the cap still runs the pattern', () => {
    expect(MethodSchema.safeParse('m'.repeat(MAX_NAME_CHARS)).success).toBe(true);
    expect(MethodSchema.safeParse('M'.repeat(MAX_NAME_CHARS)).error?.issues.map((i) => i.code)).toEqual(['invalid_format']);
    expect(IdSchema.safeParse('/'.repeat(MAX_ID_CHARS)).error?.issues.map((i) => i.code)).toEqual(['invalid_format']);
  });
});

describe('bridge schemas: Response and Event', () => {
  it('accepts ok and error responses; an error id may be null', () => {
    expect(ResponseSchema.safeParse({ v: 1, id: 'r1', ok: true, result: [1, 'x'] }).success).toBe(true);
    const err = { v: 1, id: null, ok: false, error: { code: 'invalid_json', message: 'm' } };
    expect(ResponseSchema.safeParse(err).success).toBe(true);
  });

  it('rejects mixed shapes and unknown error codes', () => {
    expect(ResponseSchema.safeParse({ v: 1, id: 'r1', ok: true, result: 1, error: null }).success).toBe(false);
    expect(ResponseSchema.safeParse({ v: 1, id: null, ok: true, result: 1 }).success).toBe(false);
    const err = { v: 1, id: 'r1', ok: false, error: { code: 'teapot', message: 'm' } };
    expect(ResponseSchema.safeParse(err).success).toBe(false);
    expect(ERROR_CODES).not.toContain('teapot');
  });

  it('error.message is 1..MAX_ERROR_MESSAGE_CHARS characters', () => {
    const msg = (message: string) => ErrorSchema.safeParse({ code: 'internal_error', message }).success;
    expect(msg('')).toBe(false);
    expect(msg('m')).toBe(true);
    expect(msg('m'.repeat(MAX_ERROR_MESSAGE_CHARS))).toBe(true);
    expect(msg('m'.repeat(MAX_ERROR_MESSAGE_CHARS + 1))).toBe(false);
    const empty = { v: 1, id: 'r1', ok: false, error: { code: 'internal_error', message: '' } };
    expect(ResponseSchema.safeParse(empty).success).toBe(false);
  });

  it('accepts an event and bounds seq', () => {
    expect(EventSchema.parse(event)).toEqual(event);
    expect(EventSchema.safeParse({ ...event, seq: Number.MAX_SAFE_INTEGER }).success).toBe(true);
    for (const seq of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, '1']) {
      expect(EventSchema.safeParse({ ...event, seq }).success).toBe(false);
    }
  });

  it('requires agentId on an event and rejects identity extras', () => {
    const { agentId: _a, ...noAgent } = event;
    expect(EventSchema.safeParse(noAgent).success).toBe(false);
    expect(EventSchema.safeParse({ ...event, channel: 'client' }).success).toBe(false);
  });
});

describe('bounded JSON values', () => {
  it('accepts plain JSON data, including a null-prototype object', () => {
    const nullProto: unknown = Object.assign(Object.create(null), { k: 1 });
    for (const v of [null, true, 0, -1.5, '', 'x', [], {}, [1, [2, [3]]], { a: { b: ['c'] } }, nullProto]) {
      expect(checkJsonValue(v)).toBeUndefined();
    }
  });

  class Box {
    readonly x = 1;
  }
  const getter = Object.defineProperty({}, 'g', { get: () => 1, enumerable: true });
  const hidden = Object.defineProperty({}, 'h', { value: 1, enumerable: false });
  const sparse: unknown[] = [];
  sparse[2] = 1;
  class List extends Array<number> {}

  it.each([
    ['undefined', undefined],
    ['function', () => 1],
    ['bigint', 1n],
    ['symbol', Symbol('s')],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['class instance', new Box()],
    ['Date', new Date(0)],
    ['Map', new Map()],
    ['getter', getter],
    ['non-enumerable property', hidden],
    ['symbol key', { [Symbol('k')]: 1 }],
    ['__proto__ key', JSON.parse('{"__proto__": {"polluted": true}}') as unknown],
    ['sparse array', sparse],
    ['array subclass', List.from([1])],
    ['undefined inside', { a: undefined }],
  ])('rejects %s', (_name, v) => {
    expect(checkJsonValue(v)?.reason).toBe('invalid');
  });

  it('names the rule for holes and subclasses', () => {
    expect(checkJsonValue(sparse)?.rule).toBe('sparse array');
    expect(checkJsonValue(List.from([1]))?.rule).toBe('array subclass');
    expect(checkJsonValue(new Box())?.rule).toBe('not a plain object');
    expect(checkJsonValue(getter)?.rule).toBe('not a data property');
  });

  it('caps strings, keys, arrays, objects, depth and total values at exactly their limits', () => {
    const L = { maxDepth: 3, maxStringChars: 5, maxKeyChars: 2, maxArrayItems: 3, maxObjectKeys: 2, maxNodes: 20 };
    expect(checkJsonValue('12345', L)).toBeUndefined();
    expect(checkJsonValue('123456', L)?.rule).toBe('string too long');
    expect(checkJsonValue({ ab: 1 }, L)).toBeUndefined();
    expect(checkJsonValue({ abc: 1 }, L)?.rule).toBe('key too long');
    expect(checkJsonValue([1, 2, 3], L)).toBeUndefined();
    expect(checkJsonValue([1, 2, 3, 4], L)?.rule).toBe('array too long');
    expect(checkJsonValue({ a: 1, b: 2, c: 3 }, L)?.rule).toBe('too many keys');
    expect(checkJsonValue([[[1]]], L)).toBeUndefined();
    expect(checkJsonValue([[[[1]]]], L)?.rule).toBe('nesting too deep');
    expect(checkJsonValue([[1, 2, 3], [1, 2, 3], [1, 2, 3]], L)).toBeUndefined(); // 13 values
    expect(checkJsonValue({ a: [[1, 2, 3], [1, 2, 3], [1, 2, 3]], b: [[1, 2, 3], [1, 2, 3]] }, L)?.rule).toBe('too many values'); // 23
    for (const v of ['123456', [1, 2, 3, 4], [[[[1]]]]]) expect(checkJsonValue(v, L)?.reason).toBe('too_large');
  });

  it('a cycle is caught by the depth cap, not followed forever', () => {
    const a: Record<string, unknown> = {};
    a['self'] = a;
    expect(checkJsonValue(a)?.rule).toBe('nesting too deep');
  });

  it('default limits are the documented ones', () => {
    expect(JSON_LIMITS).toEqual({
      maxDepth: 32,
      maxStringChars: 1024 * 1024,
      maxKeyChars: 256,
      maxArrayItems: 10_000,
      maxObjectKeys: 1_000,
      maxNodes: 100_000,
    });
    expect(Object.isFrozen(JSON_LIMITS)).toBe(true);
  });

  it('a payload string over the default cap fails the schema with a too_large issue', () => {
    const r = RequestSchema.safeParse({ ...base, params: 'x'.repeat(JSON_LIMITS.maxStringChars + 1) });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['params']);
    expect(r.error?.issues[0]?.code).toBe('custom');
  });
});

describe('utf8Length', () => {
  it.each(['', 'abc', 'é', '✓', '😀', 'a😀é✓', '\ud800', 'x\udc00y', '\ud83d'])('matches TextEncoder for %j', (s) => {
    expect(utf8Length(s)).toBe(new TextEncoder().encode(s).length);
  });

  it('stops counting once over the limit', () => {
    expect(utf8Length('x'.repeat(1000), 10)).toBe(11);
  });
});
