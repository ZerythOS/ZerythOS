// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Loopback transport, including the A-23 test (atlas-redesign 3.3, 8.5): an oversize frame and an
// oversize field are rejected with an error Response, and nothing throws or crashes.
import { describe, expect, it } from 'vitest';
import {
  type BridgeEvent,
  type BridgeResponse,
  DEFAULT_MAX_FRAME_BYTES,
  JSON_LIMITS,
  type JsonValue,
  type MethodHandler,
  PROTOCOL_VERSION,
  ResponseSchema,
  createLoopbackTransport,
} from '../../src/bridge/index.ts';

const echo: MethodHandler = (params) => params;

/** A deliberately lying type guard: lets a test hand the transport a value the types would refuse. */
function pretendJson(_v: unknown): _v is JsonValue {
  return true;
}

function transport(extra: Record<string, MethodHandler> = {}, maxFrameBytes?: number) {
  const methods = new Map<string, MethodHandler>([['test.echo', echo], ...Object.entries(extra)]);
  return createLoopbackTransport(maxFrameBytes === undefined ? { methods } : { methods, maxFrameBytes });
}

function req(params: JsonValue, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { v: PROTOCOL_VERSION, id: 'r1', method: 'test.echo', params, ...over };
}

function errorOf(r: BridgeResponse): { code: string; data?: unknown } {
  if (r.ok) throw new Error('expected an error response, got ok');
  return r.error;
}

/** Parse a raw response frame and check it against the schema. */
function decode(text: string): BridgeResponse {
  return ResponseSchema.parse(JSON.parse(text));
}

describe('loopback: round trip', () => {
  it('echoes params as a result', async () => {
    const t = transport();
    const r = await t.request(req({ a: [1, 'two', null, true] }));
    expect(r).toEqual({ v: 1, id: 'r1', ok: true, result: { a: [1, 'two', null, true] } });
  });

  it('nothing is shared across the boundary: the handler gets its own copy, and so does the caller', async () => {
    const sent = { list: [1, 2] };
    let seen: JsonValue | undefined;
    const t = transport({
      'test.keep': (params) => {
        seen = params;
        if (typeof params === 'object' && params !== null && !Array.isArray(params)) params['mutated'] = true;
        return params;
      },
    });
    const r = await t.request(req(sent, { method: 'test.keep' }));
    expect(seen).not.toBe(sent);
    expect(sent).toEqual({ list: [1, 2] });
    expect(r.ok && r.result).toEqual({ list: [1, 2], mutated: true });
    expect(r.ok && r.result).not.toBe(seen);
  });

  it('the far end runs asynchronously, never inside the sender\'s call', async () => {
    let called = false;
    const t = transport({
      'test.mark': () => {
        called = true;
        return null;
      },
    });
    const pending = t.request(req(null, { method: 'test.mark' }));
    expect(called).toBe(false);
    expect((await pending).ok).toBe(true);
    expect(called).toBe(true);
  });

  it('passes the request id and agentId to the handler as context', async () => {
    const t = transport({ 'test.ctx': (_p, ctx) => ({ id: ctx.id, agentId: ctx.agentId ?? null }) });
    const a = await t.request(req(null, { method: 'test.ctx', id: 'x-1' }));
    const b = await t.request(req(null, { method: 'test.ctx', id: 'x-2', agentId: 'agent-7' }));
    expect(a.ok && a.result).toEqual({ id: 'x-1', agentId: null });
    expect(b.ok && b.result).toEqual({ id: 'x-2', agentId: 'agent-7' });
  });

  it('later changes to the caller\'s method map do not apply', async () => {
    const methods = new Map<string, MethodHandler>([['test.echo', echo]]);
    const t = createLoopbackTransport({ methods });
    methods.set('test.late', () => 'late');
    expect(errorOf(await t.request(req(null, { method: 'test.late' }))).code).toBe('method_not_found');
  });
});

describe('loopback: A-23 limits (oversize frame and oversize field)', () => {
  it('an oversize frame (default 8 MiB) gets frame_too_large, id null, without parsing it', async () => {
    const t = transport();
    expect(DEFAULT_MAX_FRAME_BYTES).toBe(8 * 1024 * 1024);
    expect(t.maxFrameBytes).toBe(DEFAULT_MAX_FRAME_BYTES);
    const head = JSON.stringify(req('')).slice(0, -2); // ...,"params":"
    const pad = DEFAULT_MAX_FRAME_BYTES - head.length - 2 + 1;
    const frame = head + 'x'.repeat(pad) + '"}';
    expect(frame.length).toBe(DEFAULT_MAX_FRAME_BYTES + 1);
    const r = decode(await t.receive(frame));
    expect(r).toEqual({
      v: 1,
      id: null,
      ok: false,
      error: { code: 'frame_too_large', message: 'frame exceeds the maximum frame size', data: { maxFrameBytes: DEFAULT_MAX_FRAME_BYTES } },
    });
  });

  it('an oversize frame that is not even JSON is still refused on size first', async () => {
    const t = transport({}, 4096);
    expect(errorOf(decode(await t.receive('{'.repeat(4097)))).code).toBe('frame_too_large');
    expect(errorOf(decode(await t.receive('{'.repeat(4096)))).code).toBe('invalid_json');
  });

  it('the frame cap counts UTF-8 bytes, not UTF-16 units', async () => {
    const t = transport({}, 4096);
    const frame = JSON.stringify(req('é'.repeat(2100))); // ~2150 units, ~4250 bytes
    expect(frame.length).toBeLessThan(4096);
    expect(new TextEncoder().encode(frame).length).toBeGreaterThan(4096);
    expect(errorOf(decode(await t.receive(frame))).code).toBe('frame_too_large');
  });

  it('a frame of exactly the maximum size is accepted, one byte more is not', async () => {
    const t = transport({ 'test.size': (p) => (typeof p === 'string' ? p.length : null) }, 4096);
    const head = JSON.stringify(req('', { method: 'test.size' })).slice(0, -2);
    const frame = (pad: number): string => head + 'x'.repeat(pad) + '"}';
    const exact = 4096 - head.length - 2;
    expect(frame(exact).length).toBe(4096);
    expect(decode(await t.receive(frame(exact)))).toEqual({ v: 1, id: 'r1', ok: true, result: exact });
    expect(errorOf(decode(await t.receive(frame(exact + 1)))).code).toBe('frame_too_large');
  });

  it('an oversize field within a legal frame gets field_too_large, naming the envelope key', async () => {
    const t = transport();
    const r = await t.request(req('x'.repeat(JSON_LIMITS.maxStringChars + 1)));
    expect(r.id).toBe('r1');
    expect(errorOf(r)).toEqual({ code: 'field_too_large', message: 'a field exceeds its maximum size', data: { field: 'params' } });
  });

  it.each([
    ['id', { id: 'i'.repeat(129) }],
    ['method', { method: 'm'.repeat(65) }],
    ['agentId', { agentId: 'a'.repeat(129) }],
  ])('an oversize %s gets field_too_large', async (field, over) => {
    const r = await transport().request(req(null, over));
    expect(errorOf(r)).toMatchObject({ code: 'field_too_large', data: { field } });
  });

  // An oversize name far over its cap but inside the frame cap must still be field_too_large with the
  // request's id: the length check stops validation before the name pattern runs on megabytes of text
  // (on such input V8's regexp engine throws RangeError, which only the last-resort catch would answer,
  // as internal_error with id null).
  it.each([
    ['method', 'r1', { method: 'a.'.repeat(4_000_000) }],
    ['id', null, { id: 'a.'.repeat(4_000_000) }],
    ['agentId', 'r1', { agentId: 'a.'.repeat(4_000_000) }],
  ])('a multi-MB %s inside the frame cap gets field_too_large, not the catch-all', async (field, id, over) => {
    const t = transport();
    const frame = JSON.stringify(req(null, over));
    expect(frame.length).toBeGreaterThan(8_000_000);
    expect(new TextEncoder().encode(frame).length).toBeLessThanOrEqual(t.maxFrameBytes);
    expect(decode(await t.receive(frame))).toEqual({
      v: 1,
      id,
      ok: false,
      error: { code: 'field_too_large', message: 'a field exceeds its maximum size', data: { field } },
    });
  });

  it('oversize arrays, objects, keys and nesting inside params are field_too_large', async () => {
    const t = transport();
    let deep: JsonValue = 1;
    for (let i = 0; i < JSON_LIMITS.maxDepth + 1; i++) deep = [deep];
    const wide: Record<string, number> = {};
    for (let i = 0; i <= JSON_LIMITS.maxObjectKeys; i++) wide['k' + String(i)] = i;
    for (const params of [new Array<number>(JSON_LIMITS.maxArrayItems + 1).fill(0), wide, { ['k'.repeat(257)]: 1 }, deep]) {
      expect(errorOf(await t.request(req(params))).code).toBe('field_too_large');
    }
  });

  it('a deeply nested frame within the size cap does not crash the parser or the checker', async () => {
    const t = transport();
    const n = 1_000_000;
    const frame = '{"v":1,"id":"r1","method":"test.echo","params":' + '['.repeat(n) + ']'.repeat(n) + '}';
    const r = decode(await t.receive(frame));
    expect(r.ok).toBe(false);
    expect(['field_too_large', 'invalid_json']).toContain(errorOf(r).code);
  });

  it('a result that makes the response too large gets response_too_large', async () => {
    const t = transport({ 'test.big': () => 'y'.repeat(3000) }, 2048);
    // The server end refuses it (the id is kept), so the client never receives an oversize frame.
    const raw = await t.receive(JSON.stringify(req(null, { method: 'test.big' })));
    expect(raw.length).toBeLessThan(2048);
    const r = decode(raw);
    expect(r.id).toBe('r1');
    expect(errorOf(r)).toEqual({
      code: 'response_too_large',
      message: 'response exceeds the maximum frame size',
      data: { maxFrameBytes: 2048 },
    });
  });

  it('maxFrameBytes is configurable within 1 KiB..64 MiB and fails loudly outside it', () => {
    expect(transport({}, 1024).maxFrameBytes).toBe(1024);
    expect(transport({}, 64 * 1024 * 1024).maxFrameBytes).toBe(64 * 1024 * 1024);
    for (const bad of [0, 1023, 64 * 1024 * 1024 + 1, 1.5, Number.NaN]) expect(() => transport({}, bad)).toThrow(RangeError);
  });
});

describe('loopback: every failure is an error response, never a throw', () => {
  it.each([
    ['not JSON', '{"v":1,', 'invalid_json'],
    ['a JSON array', '[1]', 'invalid_frame'],
    ['a JSON string', '"hello"', 'invalid_frame'],
    ['an unknown key', JSON.stringify(req(null, { channel: 'operator' })), 'invalid_frame'],
    ['another version', JSON.stringify(req(null, { v: 2 })), 'unsupported_version'],
    ['a missing version', '{"id":"r1","method":"test.echo","params":null}', 'invalid_frame'],
    ['an unknown method', JSON.stringify(req(null, { method: 'test.nope' })), 'method_not_found'],
    ['a prototype method name', JSON.stringify(req(null, { method: 'constructor' })), 'method_not_found'],
    ['a __proto__ key in params', '{"v":1,"id":"r1","method":"test.echo","params":{"__proto__":{"x":1}}}', 'invalid_frame'],
  ])('%s', async (_name, frame, code) => {
    expect(errorOf(decode(await transport().receive(frame))).code).toBe(code);
  });

  it('keeps the request id on errors when it is readable, null otherwise', async () => {
    const t = transport();
    expect(decode(await t.receive(JSON.stringify(req(null, { method: 'test.nope', id: 'keep-me' })))).id).toBe('keep-me');
    expect(decode(await t.receive(JSON.stringify(req(null, { v: 9, id: 'v9' })))).id).toBe('v9');
    expect(decode(await t.receive(JSON.stringify(req(null, { id: 'bad id', extra: 1 })))).id).toBeNull();
  });

  it('a non-string frame on the raw end is invalid_frame', async () => {
    const t = transport();
    for (const v of [undefined, null, 42, {}, new Uint8Array(3)]) expect(errorOf(decode(await t.receive(v))).code).toBe('invalid_frame');
  });

  it('a request the client cannot serialize is a local invalid_frame', async () => {
    const cyclic: Record<string, unknown> = { v: 1, id: 'r1', method: 'test.echo' };
    cyclic['params'] = cyclic;
    const t = transport();
    for (const frame of [cyclic, { v: 1, params: 1n }, undefined, () => 1]) {
      expect(errorOf(await t.request(frame)).code).toBe('invalid_frame');
    }
  });

  it('a handler that throws or rejects gets internal_error, without echoing the message', async () => {
    const t = transport({
      'test.throw': () => {
        throw new Error('secret detail \u001b]52;c;x\u0007');
      },
      'test.reject': () => Promise.reject(new Error('secret detail')),
    });
    for (const method of ['test.throw', 'test.reject']) {
      const r = await t.request(req(null, { method }));
      expect(errorOf(r)).toEqual({ code: 'internal_error', message: 'internal error' });
      expect(JSON.stringify(r)).not.toContain('secret');
    }
  });

  it('a handler result that is not plain JSON gets invalid_result', async () => {
    const bad: unknown[] = [undefined, new Date(0), new Map(), Number.NaN, { f: () => 1 }, 'z'.repeat(JSON_LIMITS.maxStringChars + 1)];
    for (const value of bad) {
      // The handler type forbids these; a JS handler or a lying type guard can still return them.
      const t = transport({ 'test.bad': () => (pretendJson(value) ? value : null) });
      expect(errorOf(await t.request(req(null, { method: 'test.bad' }))).code).toBe('invalid_result');
    }
  });

  it('error messages are fixed text and never contain input', async () => {
    const t = transport();
    const marker = 'inputMarker';
    const frames = [
      marker,
      JSON.stringify(req(null, { [marker]: 1 })),
      JSON.stringify(req(null, { method: 'x.' + marker })),
      JSON.stringify(req(null, { id: marker + ' x' })),
      JSON.stringify(req({ [marker]: marker.repeat(JSON_LIMITS.maxStringChars / marker.length + 1) })),
    ];
    for (const f of frames) expect(await t.receive(f)).not.toContain(marker);
  });
});

describe('loopback: events', () => {
  const ev = (seq: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
    v: 1,
    seq,
    agentId: 'agent-1',
    type: 'model.delta',
    data: { text: 'hi' },
    ...over,
  });

  it('delivers validated copies to every subscriber, each its own object', async () => {
    const t = transport();
    const a: BridgeEvent[] = [];
    const b: BridgeEvent[] = [];
    t.subscribe((e) => a.push(e));
    t.subscribe((e) => b.push(e));
    const sent = ev(0);
    expect(await t.emit(sent)).toEqual({ ok: true, delivered: 2 });
    expect(a).toEqual([sent]);
    expect(a[0]).not.toBe(sent);
    expect(a[0]).not.toBe(b[0]);
    expect(a[0]?.data).not.toBe(b[0]?.data);
  });

  it('seq is strictly increasing per agent; agents are independent', async () => {
    const t = transport();
    expect(await t.emit(ev(5))).toMatchObject({ ok: true });
    expect(await t.emit(ev(5))).toEqual({ ok: false, error: 'seq_out_of_order' });
    expect(await t.emit(ev(4))).toEqual({ ok: false, error: 'seq_out_of_order' });
    expect(await t.emit(ev(0, { agentId: 'agent-2' }))).toMatchObject({ ok: true });
    expect(await t.emit(ev(6))).toMatchObject({ ok: true });
  });

  it('rejects oversize and malformed events without throwing', async () => {
    const t = transport({}, 4096);
    expect(await t.emit(ev(0, { data: 'x'.repeat(JSON_LIMITS.maxStringChars + 1) }))).toEqual({ ok: false, error: 'field_too_large' });
    expect(await t.emit(ev(0, { data: 'x'.repeat(5000) }))).toEqual({ ok: false, error: 'frame_too_large' });
    expect(await t.emit(ev(0, { channel: 'agent' }))).toEqual({ ok: false, error: 'invalid_frame' });
    expect(await t.emit(ev(0, { agentId: undefined }))).toEqual({ ok: false, error: 'invalid_frame' });
    expect(await t.emit(ev(-1))).toEqual({ ok: false, error: 'invalid_frame' });
    expect(await t.emit(null)).toEqual({ ok: false, error: 'invalid_frame' });
  });

  it('a multi-MB event type inside the frame cap is field_too_large, not invalid_frame', async () => {
    const t = transport();
    let delivered = 0;
    t.subscribe(() => {
      delivered += 1;
    });
    const sent = ev(0, { type: 'a.'.repeat(4_000_000) });
    expect(new TextEncoder().encode(JSON.stringify(sent)).length).toBeLessThanOrEqual(t.maxFrameBytes);
    expect(await t.emit(sent)).toEqual({ ok: false, error: 'field_too_large' });
    expect(delivered).toBe(0);
  });

  it('a throwing subscriber is contained and counted; the others still get the event', async () => {
    const t = transport();
    const got: number[] = [];
    t.subscribe(() => {
      throw new Error('boom');
    });
    t.subscribe((e) => got.push(e.seq));
    expect(await t.emit(ev(1))).toEqual({ ok: true, delivered: 1 });
    expect(t.listenerErrors).toBe(1);
    expect(got).toEqual([1]);
  });

  it('unsubscribe stops delivery', async () => {
    const t = transport();
    const got: number[] = [];
    const off = t.subscribe((e) => got.push(e.seq));
    await t.emit(ev(1));
    off();
    await t.emit(ev(2));
    expect(got).toEqual([1]);
  });
});
