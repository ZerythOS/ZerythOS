// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Property tests for the Bridge schemas and the loopback transport (fast-check). The nightly job is meant
// to run these longer (atlas-redesign 8.6); the per-PR run uses the fast-check defaults.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  EventSchema,
  JSON_LIMITS,
  type JsonValue,
  MAX_AGENT_ID_CHARS,
  MAX_ID_CHARS,
  MAX_NAME_CHARS,
  PROTOCOL_VERSION,
  RequestSchema,
  ResponseSchema,
  checkJsonValue,
  createLoopbackTransport,
  utf8Length,
} from '../../src/bridge/index.ts';

const id = fc.stringMatching(/^[A-Za-z0-9._:-]{1,128}$/);
const agentId = fc.stringMatching(/^[A-Za-z0-9._:-]{1,128}$/);
const name = fc.stringMatching(/^[a-z][A-Za-z0-9]{0,8}(\.[a-z][A-Za-z0-9]{0,8}){0,3}$/);
// Typed as unknown: fast-check may generate "__proto__" keys, which the schemas must refuse.
const json: fc.Arbitrary<unknown> = fc.jsonValue({ maxDepth: 6 });

/** What JSON text does to a value (-0 becomes 0, and so on): the only change a round trip may make. */
function viaJson(v: unknown): unknown {
  return JSON.parse(JSON.stringify(v));
}

const request = fc.record(
  { v: fc.constant(PROTOCOL_VERSION), id, method: name, agentId, params: json },
  { requiredKeys: ['v', 'id', 'method', 'params'] },
);

const event = fc.record({
  v: fc.constant(PROTOCOL_VERSION),
  seq: fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }),
  agentId,
  type: name,
  data: json,
});

function echoTransport() {
  return createLoopbackTransport({ methods: new Map([['test.echo', (p: JsonValue) => p]]) });
}

describe('bridge properties: schemas', () => {
  it('every generated request is valid unless its params break a JSON rule, and survives a JSON round trip', () => {
    fc.assert(
      fc.property(request, (r) => {
        const parsed = RequestSchema.safeParse(viaJson(r));
        expect(parsed.success).toBe(checkJsonValue(viaJson(r.params)) === undefined);
        if (parsed.success) expect(parsed.data).toEqual(viaJson(r));
      }),
    );
  });

  it('every generated event is valid (same rule) and round-trips', () => {
    fc.assert(
      fc.property(event, (e) => {
        const parsed = EventSchema.safeParse(viaJson(e));
        expect(parsed.success).toBe(checkJsonValue(viaJson(e.data)) === undefined);
        if (parsed.success) expect(parsed.data).toEqual(viaJson(e));
      }),
    );
  });

  it('any extra envelope key is rejected', () => {
    const extra = fc.string({ minLength: 1, maxLength: 20 }).filter((k) => !['v', 'id', 'method', 'agentId', 'params'].includes(k));
    fc.assert(
      fc.property(request, extra, fc.jsonValue({ maxDepth: 1 }), (r, k, val) => {
        expect(RequestSchema.safeParse({ ...r, [k]: val }).success).toBe(false);
      }),
    );
  });

  it('a string field one character over its cap is always rejected, at the cap it is not', () => {
    const caps: ReadonlyArray<readonly [string, number, string]> = [
      ['id', MAX_ID_CHARS, 'i'],
      ['agentId', MAX_AGENT_ID_CHARS, 'a'],
      ['method', MAX_NAME_CHARS, 'm'],
    ];
    const fields = fc.constantFrom(...caps);
    fc.assert(
      fc.property(request, fields, (r, [field, max, ch]) => {
        const base = { ...r, params: null };
        expect(RequestSchema.safeParse({ ...base, [field]: ch.repeat(max) }).success).toBe(true);
        expect(RequestSchema.safeParse({ ...base, [field]: ch.repeat(max + 1) }).success).toBe(false);
      }),
    );
  });

  it('checkJsonValue never throws, whatever it is given', () => {
    fc.assert(
      fc.property(fc.anything({ withBigInt: true, withDate: true, withMap: true, withSet: true, withTypedArray: true, withNullPrototype: true }), (v) => {
        expect(() => checkJsonValue(v)).not.toThrow();
      }),
    );
  });

  it('utf8Length agrees with TextEncoder on any string, lone surrogates included', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 64 }), (s) => {
        expect(utf8Length(s)).toBe(new TextEncoder().encode(s).length);
      }),
    );
  });
});

describe('bridge properties: loopback', () => {
  it('a valid request comes back ok with result equal to its params (echo)', async () => {
    const t = echoTransport();
    await fc.assert(
      fc.asyncProperty(request, async (r) => {
        const res = await t.request({ ...r, method: 'test.echo' });
        if (checkJsonValue(viaJson(r.params)) !== undefined) {
          expect(res.ok).toBe(false);
          return;
        }
        expect(res).toEqual({ v: 1, id: r.id, ok: true, result: viaJson(r.params) });
      }),
    );
  });

  it('receive() never rejects, and always answers with one valid Response frame', async () => {
    const t = echoTransport();
    const frames = fc.oneof(
      fc.string({ unit: 'binary', maxLength: 200 }),
      fc.jsonValue().map((v) => JSON.stringify(v)),
      request.map((r) => JSON.stringify({ ...r, method: 'test.echo' })),
      fc.tuple(request, fc.string({ maxLength: 10 }), fc.jsonValue({ maxDepth: 1 })).map(([r, k, v]) => JSON.stringify({ ...r, [k]: v })),
      fc.anything(),
    );
    await fc.assert(
      fc.asyncProperty(frames, async (frame) => {
        const text = await t.receive(frame);
        const parsed = ResponseSchema.safeParse(JSON.parse(text));
        expect(parsed.success).toBe(true);
        if (parsed.success && !parsed.data.ok) expect(ERROR_CODES).toContain(parsed.data.error.code);
      }),
    );
  });

  it('an oversize params string is always field_too_large, whatever else the request holds', async () => {
    const t = echoTransport();
    const big = 'x'.repeat(JSON_LIMITS.maxStringChars + 1);
    await fc.assert(
      fc.asyncProperty(request, fc.constantFrom('direct', 'nested', 'key'), async (r, where) => {
        const params = where === 'direct' ? big : where === 'nested' ? { a: [r.params, big] } : { a: { b: big } };
        const res = await t.request({ ...r, method: 'test.echo', params });
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.error).toMatchObject({ code: 'field_too_large', data: { field: 'params' } });
      }),
      { numRuns: 20 },
    );
  });

  it('a frame over the configured maximum is always frame_too_large, under it never', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1024, max: 8192 }), fc.integer({ min: 1, max: 3000 }), async (max, extra) => {
        const t = createLoopbackTransport({ methods: new Map(), maxFrameBytes: max });
        const over = await t.receive('x'.repeat(max + extra));
        const under = await t.receive('x'.repeat(max));
        expect(ResponseSchema.parse(JSON.parse(over))).toMatchObject({ ok: false, error: { code: 'frame_too_large' } });
        expect(ResponseSchema.parse(JSON.parse(under))).toMatchObject({ ok: false, error: { code: 'invalid_json' } });
      }),
      { numRuns: 30 },
    );
  });

  it('events with increasing seq are all delivered as equal copies; any repeat or step back is refused', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(event, { minLength: 1, maxLength: 8 }), async (events) => {
        const t = echoTransport();
        const got: unknown[] = [];
        t.subscribe((e) => got.push(e));
        const last = new Map<string, number>();
        const expected: unknown[] = [];
        for (const e of events) {
          const res = await t.emit(e);
          const prev = last.get(e.agentId);
          if (checkJsonValue(viaJson(e.data)) !== undefined) {
            expect(res.ok).toBe(false);
          } else if (prev !== undefined && e.seq <= prev) {
            expect(res).toEqual({ ok: false, error: 'seq_out_of_order' });
          } else {
            expect(res).toEqual({ ok: true, delivered: 1 });
            last.set(e.agentId, e.seq);
            expected.push(viaJson(e));
          }
        }
        expect(got).toEqual(expected);
      }),
    );
  });
});
