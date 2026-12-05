// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Self-tests for the mock provider (test/support/mock-provider.ts).
import http from 'node:http';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type MockProvider,
  SSE_HEAD,
  rawHead,
  sseEvent,
  sseScript,
  startMockProvider,
} from './support/mock-provider.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();

let mock: MockProvider | undefined;
afterEach(async () => {
  await mock?.close();
  mock = undefined;
});

async function start(opts?: Parameters<typeof startMockProvider>[0]): Promise<MockProvider> {
  mock = await startMockProvider(opts);
  return mock;
}

interface RawResult {
  readonly bytes: Uint8Array;
  /** Separate 'data' events the client saw. */
  readonly reads: number;
  /** 'end' for a FIN, otherwise the socket error code. */
  readonly how: string;
}

/** Send exact bytes over a fresh TCP connection and collect every byte until the server ends it. */
function rawExchange(port: number, request: Uint8Array | string): Promise<RawResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const done = (how: string): void => {
      if (settled) return;
      settled = true;
      resolve({ bytes: new Uint8Array(Buffer.concat(chunks)), reads: chunks.length, how });
    };
    const s = net.connect({ host: '127.0.0.1', port }, () => {
      s.write(request);
    });
    s.on('data', (c: Buffer) => chunks.push(c));
    s.on('end', () => {
      done('end');
    });
    s.on('error', (e: NodeJS.ErrnoException) => {
      done(e.code ?? 'error');
    });
    s.on('close', () => {
      done('close');
    });
  });
}

/** A node:http client request; resolves with the body and how the response ended. */
function httpGet(port: number, path: string): Promise<{ status: number; body: string; how: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      let how = 'end';
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('aborted', () => {
        how = 'aborted';
      });
      res.on('error', (e: NodeJS.ErrnoException) => {
        how = e.code ?? 'error';
      });
      res.on('close', () => {
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), how });
      });
    });
    req.on('error', reject);
  });
}

describe('mock provider: binding', () => {
  it('listens on 127.0.0.1 with an ephemeral port', async () => {
    const m = await start();
    expect(m.port).toBeGreaterThan(0);
    expect(m.url).toBe('http://127.0.0.1:' + String(m.port));
  });

  it('two mocks get two different ports', async () => {
    const a = await start();
    const b = await startMockProvider();
    try {
      expect(b.port).not.toBe(a.port);
    } finally {
      await b.close();
    }
  });

  it('rejects a bad maxCaptureBytes', async () => {
    await expect(startMockProvider({ maxCaptureBytes: 0 })).rejects.toThrow(RangeError);
    await expect(startMockProvider({ maxCaptureBytes: 1.5 })).rejects.toThrow(RangeError);
  });
});

describe('mock provider: request capture', () => {
  it('captures the exact request bytes, including whitespace the parser trims and header case', async () => {
    const m = await start();
    m.respond([{ write: rawHead(204, 'No Content', [['Connection', 'close']]) }, { end: true }]);
    const sent =
      'POST /v1/messages?beta=true HTTP/1.1\r\nHost: mock\r\nX-Api-Key:   <key: test>  \r\n' +
      'x-dup: one\r\nX-Dup: two\r\nContent-Type: application/json\r\nContent-Length: 13\r\n\r\n{"a":"b c"}\r\n';
    const res = await rawExchange(m.port, sent);
    expect(dec.decode(res.bytes)).toMatch(/^HTTP\/1\.1 204 No Content\r\n/);
    const [r] = m.requests;
    expect(r).toBeDefined();
    if (r === undefined) return;
    expect(dec.decode(r.raw)).toBe(sent);
    expect(r.method).toBe('POST');
    expect(r.path).toBe('/v1/messages?beta=true');
    expect(r.httpVersion).toBe('1.1');
    expect(r.rawHeaders).toEqual([
      ['Host', 'mock'],
      ['X-Api-Key', '<key: test>'],
      ['x-dup', 'one'],
      ['X-Dup', 'two'],
      ['Content-Type', 'application/json'],
      ['Content-Length', '13'],
    ]);
    expect(dec.decode(r.body)).toBe('{"a":"b c"}\r\n');
  });

  it('keeps every byte value of a binary body', async () => {
    const m = await start();
    m.respond([{ end: true }]);
    const body = new Uint8Array(256);
    for (let i = 0; i < 256; i++) body[i] = i;
    const head = enc.encode('PUT /bin HTTP/1.1\r\nHost: mock\r\nContent-Length: 256\r\n\r\n');
    const sent = new Uint8Array([...head, ...body]);
    await rawExchange(m.port, sent);
    expect(m.requests[0]?.body).toEqual(body);
    expect(m.requests[0]?.raw).toEqual(sent);
  });

  it('de-chunks a chunked body, while raw keeps the chunk framing', async () => {
    const m = await start();
    m.respond([{ end: true }]);
    const sent = 'POST /c HTTP/1.1\r\nHost: mock\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n';
    await rawExchange(m.port, sent);
    expect(dec.decode(m.requests[0]?.body)).toBe('abcde');
    expect(dec.decode(m.requests[0]?.raw)).toBe(sent);
  });

  it('captures requests from node:http clients in arrival order', async () => {
    const m = await start();
    m.respond(sseScript([sseEvent('one')]));
    m.respond(sseScript([sseEvent('two')]));
    expect((await httpGet(m.port, '/a')).body).toBe('data: one\n\n');
    expect((await httpGet(m.port, '/b')).body).toBe('data: two\n\n');
    expect(m.requests.map((r) => [r.index, r.method, r.path])).toEqual([
      [0, 'GET', '/a'],
      [1, 'GET', '/b'],
    ]);
    expect(m.pending).toBe(0);
  });

  it('requests is a copy, not the live array', async () => {
    const m = await start();
    const before = m.requests;
    m.respond([{ end: true }]);
    await rawExchange(m.port, 'GET / HTTP/1.1\r\nHost: mock\r\n\r\n');
    expect(before).toHaveLength(0);
    expect(m.requests).toHaveLength(1);
  });

  it('a script function sees the captured request', async () => {
    const m = await start();
    m.respond((req) => [{ write: rawHead(200, 'OK', [['Content-Length', String(req.body.length)]]) }, { write: req.body }, { end: true }]);
    const res = await rawExchange(m.port, 'POST /echo HTTP/1.1\r\nHost: mock\r\nContent-Length: 4\r\n\r\nping');
    expect(dec.decode(res.bytes)).toMatch(/\r\n\r\nping$/);
  });

  it('fails loudly (errors, socket destroyed) when a connection exceeds the capture limit', async () => {
    const m = await start({ maxCaptureBytes: 64 });
    m.respond([{ end: true }]);
    const res = await rawExchange(m.port, 'POST / HTTP/1.1\r\nHost: mock\r\nContent-Length: 200\r\n\r\n' + 'x'.repeat(200));
    expect(res.bytes).toHaveLength(0);
    expect(m.errors.join('\n')).toMatch(/capture limit exceeded/);
    expect(m.requests).toHaveLength(0);
  });
});

describe('mock provider: scripted raw replies', () => {
  it('writes the scripted bytes verbatim', async () => {
    const m = await start();
    const events = [sseEvent('{"type":"start"}', 'message_start'), sseEvent('line1\nline2'), sseEvent('[DONE]')];
    m.respond(sseScript(events));
    const res = await rawExchange(m.port, 'GET /sse HTTP/1.1\r\nHost: mock\r\n\r\n');
    expect(dec.decode(res.bytes)).toBe(SSE_HEAD + events.join(''));
    expect(res.how).toBe('end');
    expect(events[0]).toBe('event: message_start\ndata: {"type":"start"}\n\n');
    expect(events[1]).toBe('data: line1\ndata: line2\n\n');
  });

  it('splits the body into separate reads with delays, including inside a UTF-8 character', async () => {
    const m = await start();
    const events = [sseEvent('héllo ✓')];
    m.respond(sseScript(events, { splitEvery: 3, delayMs: 15 }));
    const res = await rawExchange(m.port, 'GET /sse HTTP/1.1\r\nHost: mock\r\n\r\n');
    const expected = enc.encode(SSE_HEAD + events.join(''));
    expect(res.bytes).toEqual(expected);
    const bodyLen = expected.length - enc.encode(SSE_HEAD).length;
    // Head plus one read per piece. A 15 ms gap per piece makes coalescing on loopback practically impossible.
    expect(res.reads).toBe(1 + Math.ceil(bodyLen / 3));
  });

  it('delay steps hold the stream back', async () => {
    const m = await start();
    m.respond([{ write: SSE_HEAD }, { delay: 120 }, { write: sseEvent('late') }, { end: true }]);
    const t0 = performance.now();
    const res = await rawExchange(m.port, 'GET / HTTP/1.1\r\nHost: mock\r\n\r\n');
    expect(performance.now() - t0).toBeGreaterThanOrEqual(100);
    expect(dec.decode(res.bytes)).toBe(SSE_HEAD + 'data: late\n\n');
  });

  it('destroy mid-stream: a framed body ends early and the client sees an abort', async () => {
    const m = await start();
    m.respond([
      { write: rawHead(200, 'OK', [['Content-Type', 'text/event-stream'], ['Content-Length', '1000']]) },
      { write: sseEvent('partial') },
      { delay: 10 },
      { destroy: true },
    ]);
    const res = await httpGet(m.port, '/');
    expect(res.status).toBe(200);
    expect(res.body).toBe('data: partial\n\n');
    expect(res.how).not.toBe('end');
  });

  it('reset sends an RST: the raw client gets ECONNRESET', async () => {
    const m = await start();
    m.respond([{ write: SSE_HEAD }, { write: sseEvent('x') }, { delay: 10 }, { reset: true }]);
    const res = await rawExchange(m.port, 'GET / HTTP/1.1\r\nHost: mock\r\n\r\n');
    expect(res.how).toBe('ECONNRESET');
  });

  it('a script without an explicit ending ends the stream gracefully', async () => {
    const m = await start();
    m.respond([{ write: SSE_HEAD }, { write: sseEvent('only') }]);
    const res = await rawExchange(m.port, 'GET / HTTP/1.1\r\nHost: mock\r\n\r\n');
    expect(res.how).toBe('end');
    expect(dec.decode(res.bytes)).toBe(SSE_HEAD + 'data: only\n\n');
  });

  it('a request with nothing queued gets a fixed 500 and is counted', async () => {
    const m = await start();
    const res = await httpGet(m.port, '/nobody-home');
    expect(res.status).toBe(500);
    expect(res.body).toContain('mock: no scripted response');
    expect(m.unexpected).toBe(1);
  });

  it('sseScript rejects a bad split size', () => {
    expect(() => sseScript([], { splitEvery: 0 })).toThrow(RangeError);
  });
});

describe('mock provider: shutdown', () => {
  it('close() ends a hanging stream, cancels pending delays and is idempotent', async () => {
    const m = await start();
    m.respond([{ write: SSE_HEAD }, { hang: true }]);
    m.respond([{ write: SSE_HEAD }, { delay: 60_000 }, { write: 'never' }]);
    const hanging = rawExchange(m.port, 'GET /h HTTP/1.1\r\nHost: mock\r\n\r\n');
    const delayed = rawExchange(m.port, 'GET /d HTTP/1.1\r\nHost: mock\r\n\r\n');
    while (m.requests.length < 2) await new Promise((r) => setTimeout(r, 5));
    const t0 = performance.now();
    await Promise.all([m.close(), m.close()]);
    const [h, d] = await Promise.all([hanging, delayed]);
    expect(performance.now() - t0).toBeLessThan(5_000);
    expect(dec.decode(h.bytes)).toBe(SSE_HEAD);
    expect(dec.decode(d.bytes)).not.toContain('never');
    await m.idle(); // the delayed script was woken up, not left waiting on its timer
    expect(m.errors).toEqual([]);
  });

  it('close() leaves no timer behind', async () => {
    const timeouts = (): number => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
    const before = timeouts();
    const m = await start();
    m.respond([{ write: SSE_HEAD }, { delay: 60_000 }]);
    const pending = rawExchange(m.port, 'GET / HTTP/1.1\r\nHost: mock\r\n\r\n');
    // Wait until the scripted 60 s delay is armed. A fixed sleep was not enough under CPU load; the deadline only bounds
    // the wait (the test still fails if the timer never appears), and it is far below the delay itself.
    const deadline = Date.now() + 10_000;
    while ((m.requests.length < 1 || timeouts() <= before) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
    expect(timeouts()).toBeGreaterThan(before);
    await m.close();
    await pending;
    expect(timeouts()).toBe(before);
  });

  it('idle() resolves at once with nothing playing, and after a scripted reply finishes', async () => {
    const m = await start();
    await m.idle();
    m.respond([{ write: SSE_HEAD }, { delay: 30 }, { write: sseEvent('x') }, { end: true }]);
    const res = rawExchange(m.port, 'GET / HTTP/1.1\r\nHost: mock\r\n\r\n');
    while (m.requests.length < 1) await new Promise((r) => setTimeout(r, 5));
    await m.idle();
    expect(dec.decode((await res).bytes)).toBe(SSE_HEAD + 'data: x\n\n');
  });

  it('after close() the port refuses connections and respond() throws', async () => {
    const m = await start();
    await m.close();
    const res = await rawExchange(m.port, 'GET / HTTP/1.1\r\n\r\n');
    expect(res.how).toBe('ECONNREFUSED');
    expect(() => {
      m.respond([]);
    }).toThrow(/after close/);
  });
});
