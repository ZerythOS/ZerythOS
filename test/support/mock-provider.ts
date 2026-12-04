// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Mock model provider for integration tests (atlas-redesign 8.6, "Test layers", Integration row: a local
// node:http mock on 127.0.0.1 with raw SSE control and request-byte capture, no dependency).
//
// - Listens on 127.0.0.1 only, on an ephemeral port. Nothing else is ever bound.
// - Request capture: the exact bytes received on the connection (`raw`), plus the parsed method, path
//   (the request-target as sent), HTTP version, raw header pairs (case, order and duplicates kept) and the
//   body bytes after HTTP framing (chunked transfer coding removed by the parser).
// - Responses are scripted as raw bytes written straight to the socket: the script writes the status line
//   and headers itself, so a test controls every byte (chunk splits, delays, a close mid-stream, a reset,
//   a response that never ends). node:http's ServerResponse is never used for a scripted reply.
// - One request per connection: a scripted reply ends or destroys the socket. A request that arrives
//   while no script is queued gets a fixed 500 reply and is counted in `unexpected`.
// - close() is idempotent: it stops listening, cancels pending delays, destroys every open socket and
//   resolves when the server has closed.
//
// Known gaps: plain HTTP/1.1 only (no TLS, no HTTP/2, no keep-alive or pipelining: one request per
// connection); rawHeaders values are trimmed by the parser (raw has the exact bytes); raw capture relies on
// node:http leaving its native read path once a 'data' listener is added (the self-test pins it); TCP may
// merge writes, so separate reads are only practical with a delay step between them; on loopback a client
// usually cannot tell `destroy` from `end`; the undici MockAgent.disableNetConnect() test of the Integration
// row needs undici (P1); the built-binary e2e needs the mock as a separate process (PR5/P1).
import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

/** One step of a scripted reply. */
export type Step =
  /** Write these bytes to the socket and wait until they are flushed to the kernel. */
  | { readonly write: string | Uint8Array }
  /** Wait this many milliseconds. */
  | { readonly delay: number }
  /** Half-close (FIN) after everything written so far. The script stops here. */
  | { readonly end: true }
  /** Destroy the socket without a FIN (mid-stream close). The script stops here. */
  | { readonly destroy: true }
  /** Send a TCP RST. The script stops here. */
  | { readonly reset: true }
  /** Keep the connection open, writing nothing more, until the client goes away or close() runs. */
  | { readonly hang: true };

export type Script = readonly Step[];

/** What the mock saw for one request. */
export interface CapturedRequest {
  /** 0-based, in arrival order. */
  readonly index: number;
  readonly method: string;
  /** The request-target exactly as sent (path plus query). */
  readonly path: string;
  readonly httpVersion: string;
  /** Header name/value pairs as parsed: original case and order, duplicates kept, values trimmed. */
  readonly rawHeaders: readonly (readonly [string, string])[];
  /** Body bytes after HTTP framing (Content-Length or chunked coding removed). */
  readonly body: Uint8Array;
  /** Every byte received on this connection up to the end of the request, head and framing included. */
  readonly raw: Uint8Array;
}

export interface MockProviderOptions {
  /** Upper bound for one captured connection (raw bytes). Default 16 MiB. Exceeding it fails loudly. */
  readonly maxCaptureBytes?: number;
}

export interface MockProvider {
  /** http://127.0.0.1:<port> without a trailing slash. */
  readonly url: string;
  readonly port: number;
  /** Requests seen so far, in arrival order. */
  readonly requests: readonly CapturedRequest[];
  /** Requests that arrived with no script queued (each got a fixed 500 reply). */
  readonly unexpected: number;
  /** Errors inside the mock itself (capture overflow, a failed write). Empty in a healthy run. */
  readonly errors: readonly string[];
  /** Queue a reply for the next request. A function receives the captured request. */
  respond(script: Script | ((req: CapturedRequest) => Script)): void;
  /** Scripts queued but not yet used. */
  readonly pending: number;
  /** Resolves once no scripted reply is still playing (all written, ended, or cut short by close()). */
  idle(): Promise<void>;
  close(): Promise<void>;
}

const DEFAULT_MAX_CAPTURE = 16 * 1024 * 1024;
const UNEXPECTED_REPLY =
  'HTTP/1.1 500 Internal Server Error\r\nContent-Type: text/plain\r\nContent-Length: 29\r\nConnection: close\r\n\r\n' +
  'mock: no scripted response\r\n\r\n';

/** A response head as raw text: status line, the given header lines, a blank line. */
export function rawHead(status: number, reason: string, headers: readonly (readonly [string, string])[]): string {
  let head = 'HTTP/1.1 ' + String(status) + ' ' + reason + '\r\n';
  for (const [name, value] of headers) head += name + ': ' + value + '\r\n';
  return head + '\r\n';
}

/** The usual SSE response head (close-delimited body, so the script decides where the stream ends). */
export const SSE_HEAD = rawHead(200, 'OK', [
  ['Content-Type', 'text/event-stream'],
  ['Cache-Control', 'no-cache'],
  ['Connection', 'close'],
]);

/** One SSE event as wire text: optional "event:" line, one "data:" line per line of data, blank line. */
export function sseEvent(data: string, event?: string): string {
  let out = event === undefined ? '' : 'event: ' + event + '\n';
  for (const line of data.split('\n')) out += 'data: ' + line + '\n';
  return out + '\n';
}

/**
 * A full SSE reply: the head, then the events. With `splitEvery`, the body is cut into pieces of that many
 * bytes (UTF-8 code points may be cut in half), each written separately. With `delayMs`, every body piece
 * (the first one too, so it does not ride along with the head) is preceded by that delay.
 */
export function sseScript(
  events: readonly string[],
  opts: { readonly splitEvery?: number; readonly delayMs?: number; readonly ending?: Step } = {},
): Script {
  const body = new TextEncoder().encode(events.join(''));
  const steps: Step[] = [{ write: SSE_HEAD }];
  const size = opts.splitEvery ?? body.length;
  if (!Number.isInteger(size) || size < 1) throw new RangeError('sseScript: splitEvery must be a positive integer');
  for (let i = 0; i < body.length; i += size) {
    if (opts.delayMs !== undefined) steps.push({ delay: opts.delayMs });
    steps.push({ write: body.slice(i, i + size) });
  }
  steps.push(opts.ending ?? { end: true });
  return steps;
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  let n = 0;
  for (const c of chunks) n += c.length;
  const out = new Uint8Array(n);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

function pairs(raw: readonly string[]): Array<readonly [string, string]> {
  const out: Array<readonly [string, string]> = [];
  for (let i = 0; i + 1 < raw.length; i += 2) out.push([raw[i] ?? '', raw[i + 1] ?? '']);
  return out;
}

interface Conn {
  readonly chunks: Uint8Array[];
  bytes: number;
}

/** Start a mock provider on 127.0.0.1 with an ephemeral port. */
export async function startMockProvider(opts: MockProviderOptions = {}): Promise<MockProvider> {
  const maxCapture = opts.maxCaptureBytes ?? DEFAULT_MAX_CAPTURE;
  if (!Number.isSafeInteger(maxCapture) || maxCapture < 1) throw new RangeError('maxCaptureBytes must be a positive integer');

  const requests: CapturedRequest[] = [];
  const queue: Array<Script | ((req: CapturedRequest) => Script)> = [];
  const errors: string[] = [];
  const sockets = new Set<Socket>();
  const conns = new WeakMap<Socket, Conn>();
  const timers = new Set<{ readonly timer: NodeJS.Timeout; readonly done: () => void }>();
  let unexpected = 0;
  let closing = false;
  let playing = 0;
  let idleWaiters: Array<() => void> = [];

  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      if (closing) {
        resolve();
        return;
      }
      const entry = {
        timer: setTimeout(() => {
          timers.delete(entry);
          resolve();
        }, ms),
        done: resolve,
      };
      timers.add(entry);
    });

  const write = (socket: Socket, bytes: string | Uint8Array): Promise<boolean> =>
    new Promise((resolve) => {
      if (socket.destroyed || !socket.writable) {
        resolve(false);
        return;
      }
      socket.write(bytes, (err) => {
        resolve(err === undefined || err === null);
      });
    });

  /** Run a script, keeping count of the ones in flight for idle(). Never rejects. */
  async function run(socket: Socket, script: Script): Promise<void> {
    playing += 1;
    try {
      await play(socket, script);
    } catch (e) {
      errors.push('script failed: ' + (e instanceof Error ? e.message : String(e)));
      socket.destroy();
    } finally {
      playing -= 1;
      if (playing === 0) {
        const waiters = idleWaiters;
        idleWaiters = [];
        for (const w of waiters) w();
      }
    }
  }

  async function play(socket: Socket, script: Script): Promise<void> {
    for (const step of script) {
      if (closing || socket.destroyed) return;
      if ('write' in step) {
        if (!(await write(socket, step.write))) return; // the client went away: nothing left to do
      } else if ('delay' in step) {
        await sleep(step.delay);
      } else if ('end' in step) {
        socket.end();
        return;
      } else if ('destroy' in step) {
        socket.destroy();
        return;
      } else if ('reset' in step) {
        socket.resetAndDestroy();
        return;
      } else {
        return; // hang: leave the socket open; close() or the client ends it
      }
    }
    socket.end(); // a script without an explicit ending ends gracefully
  }

  const server = http.createServer((req) => {
    const socket = req.socket;
    const body: Uint8Array[] = [];
    req.on('data', (chunk: Uint8Array) => body.push(chunk));
    req.on('error', (err: Error) => errors.push('request stream: ' + err.message));
    req.on('end', () => {
      const conn = conns.get(socket);
      if (socket.destroyed) return; // capture overflow (reported in errors) or the client went away
      const captured: CapturedRequest = {
        index: requests.length,
        method: req.method ?? '',
        path: req.url ?? '',
        httpVersion: req.httpVersion,
        rawHeaders: pairs(req.rawHeaders),
        body: concat(body),
        raw: conn === undefined ? new Uint8Array(0) : concat(conn.chunks),
      };
      requests.push(captured);
      const next = queue.shift();
      if (next === undefined) {
        unexpected += 1;
        void run(socket, [{ write: UNEXPECTED_REPLY }, { end: true }]);
        return;
      }
      let script: Script;
      try {
        script = typeof next === 'function' ? next(captured) : next;
      } catch (e) {
        errors.push('script function threw: ' + (e instanceof Error ? e.message : String(e)));
        socket.destroy();
        return;
      }
      void run(socket, script);
    });
  });
  // A scripted reply may hang or arrive late on purpose; the server's own timers must not cut it short.
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.timeout = 0;
  server.keepAliveTimeout = 0;

  // Runs after node:http's own connection listener. Adding a 'data' listener makes node:http switch the
  // socket from its native fast path back to JS 'data' events, so both the parser and this tap see every
  // chunk. The self-test pins this (raw capture equals the bytes the client sent).
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.setNoDelay(true);
    const conn: Conn = { chunks: [], bytes: 0 };
    conns.set(socket, conn);
    socket.on('data', (chunk: Uint8Array) => {
      conn.bytes += chunk.length;
      if (conn.bytes > maxCapture) {
        conn.chunks.length = 0;
        errors.push('capture limit exceeded (' + String(maxCapture) + ' bytes)');
        socket.destroy();
        return;
      }
      conn.chunks.push(chunk);
    });
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('clientError', (err: Error, socket: Socket) => {
    errors.push('client error: ' + err.message);
    socket.destroy();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const addr: AddressInfo | string | null = server.address();
  if (typeof addr !== 'object' || addr === null || addr.address !== '127.0.0.1') {
    server.close();
    throw new Error('mock provider: not bound to 127.0.0.1');
  }
  const port = addr.port;

  let closed: Promise<void> | undefined;
  return {
    url: 'http://127.0.0.1:' + String(port),
    port,
    get requests() {
      return requests.slice();
    },
    get unexpected() {
      return unexpected;
    },
    get errors() {
      return errors.slice();
    },
    get pending() {
      return queue.length;
    },
    idle() {
      if (playing === 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        idleWaiters.push(resolve);
      });
    },
    respond(script) {
      if (closing) throw new Error('mock provider: respond() after close()');
      queue.push(script);
    },
    close() {
      if (closed !== undefined) return closed;
      closing = true;
      for (const t of timers) {
        clearTimeout(t.timer);
        t.done();
      }
      timers.clear();
      closed = new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        for (const s of sockets) s.destroy();
      });
      return closed;
    },
  };
}
