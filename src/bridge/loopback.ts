// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// JSON loopback transport (atlas-redesign 3.3; stub for P0, used by the loopback CI run in P1).
//
// Both ends live in one process, but nothing crosses as an object: every frame is serialized to JSON
// text, size-checked, parsed and validated on the receiving end, so no reference, callback or class
// instance survives the trip. The server end enforces the limits (A-23): a frame over the maximum frame
// size is refused before JSON.parse runs, an oversize field fails the schema, and both come back as an
// error Response. No path throws or rejects: a handler that throws, a result that is not plain JSON and
// a response that would be too large all become error Responses too.
//
// Error responses carry only the validated request id, fixed message text, numbers and the names of
// top-level envelope keys. Nothing else from the input is echoed (untrusted text, I8).
//
// Known gaps (P0 stub; the rest is P1):
// - payloads are generic bounded JSON; per-method params/result schemas come with the method table;
// - no subscribe(agentId, fromSeq) resume, no approval requests, no in-process transport yet;
// - JSON.parse keeps the last of duplicate keys ({"id":"a","id":"b"} reads as "b"); a v2 peer whose parser
//   keeps the first would read another id or method from the same frame;
// - a frame is parsed synchronously: up to 8 MiB of JSON.parse blocks the event loop while it runs;
// - the per-agent seq table grows with the number of agents (v1 has one agent per session);
// - the A-21 exit test (an agentId in tool args or model output never reaches an envelope) needs the
//   engine (P1). Here, an "agentId" key inside params is plain data and never read as identity.
import type { z } from 'zod';
import { type JsonValue, checkJsonValue, utf8Length } from './json-value.ts';
import { DEFAULT_MAX_FRAME_BYTES, JSON_LIMITS, MAX_FRAME_BYTES_CEILING, PROTOCOL_VERSION } from './limits.ts';
import {
  type BridgeEvent,
  type BridgeResponse,
  type BridgeResponseError,
  type ErrorCode,
  EventSchema,
  IdSchema,
  RequestSchema,
  ResponseSchema,
  isTooLarge,
  topLevelField,
} from './schema.ts';

export interface MethodContext {
  readonly id: string;
  /** The agent the request is addressed to, if any. A selector, not the caller's identity (I9). */
  readonly agentId?: string;
}

/** A method implementation. Its params are a fresh parse of the frame, never the sender's object. */
export type MethodHandler = (params: JsonValue, ctx: MethodContext) => JsonValue | Promise<JsonValue>;

export interface LoopbackOptions {
  readonly methods: ReadonlyMap<string, MethodHandler>;
  /** Maximum serialized frame size in UTF-8 bytes, both directions. Default 8 MiB, at most 64 MiB. */
  readonly maxFrameBytes?: number;
}

export type EmitError = 'invalid_frame' | 'field_too_large' | 'frame_too_large' | 'seq_out_of_order';

export type EmitResult =
  | { readonly ok: true; readonly delivered: number }
  | { readonly ok: false; readonly error: EmitError };

export interface LoopbackTransport {
  readonly maxFrameBytes: number;
  /** Client end: serialize `frame`, send it, return the decoded response. Never rejects. */
  request(frame: unknown): Promise<BridgeResponse>;
  /** Server end, raw: one frame of text in, one response frame of text out. Never rejects. */
  receive(text: unknown): Promise<string>;
  /** Server to client: validate, serialize, deliver to every subscriber. Never rejects. */
  emit(event: unknown): Promise<EmitResult>;
  /** Receive decoded events. Returns the unsubscribe function. */
  subscribe(listener: (event: BridgeEvent) => void): () => void;
  /** How many times a subscriber threw (the exception is contained, delivery goes on). */
  readonly listenerErrors: number;
}

const MESSAGES: Readonly<Record<ErrorCode, string>> = {
  frame_too_large: 'frame exceeds the maximum frame size',
  invalid_json: 'frame is not valid JSON',
  invalid_frame: 'frame does not match the protocol schema',
  field_too_large: 'a field exceeds its maximum size',
  unsupported_version: 'unsupported protocol version',
  method_not_found: 'unknown method',
  invalid_result: 'method result is not a valid bridge value',
  response_too_large: 'response exceeds the maximum frame size',
  internal_error: 'internal error',
};

const REQUEST_KEYS: readonly string[] = ['v', 'id', 'method', 'agentId', 'params'];

export function errorResponse(id: string | null, code: ErrorCode, data?: JsonValue): BridgeResponseError {
  const error = data === undefined ? { code, message: MESSAGES[code] } : { code, message: MESSAGES[code], data };
  return { v: PROTOCOL_VERSION, id, ok: false, error };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** The request id, if the frame has a valid one; used only to address an error response. */
function readableId(parsed: unknown): string | null {
  if (!isPlainObject(parsed) || !Object.hasOwn(parsed, 'id')) return null;
  const r = IdSchema.safeParse(parsed['id']);
  return r.success ? r.data : null;
}

function frameTooLarge(text: string, max: number): boolean {
  // Each UTF-16 unit is at least one UTF-8 byte and at most three, so most frames skip the count.
  if (text.length > max) return true;
  if (text.length * 3 <= max) return false;
  return utf8Length(text, max) > max;
}

/** JSON.stringify that reports failure (cycles, bigint, a throwing toJSON) instead of throwing. */
function serialize(value: unknown): string | undefined {
  try {
    const text: unknown = JSON.stringify(value);
    return typeof text === 'string' ? text : undefined;
  } catch {
    return undefined;
  }
}

function parse(text: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  try {
    const value: unknown = JSON.parse(text);
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

/** Fixed, small, always serializable. */
function errorText(id: string | null, code: ErrorCode, data?: JsonValue): string {
  return JSON.stringify(errorResponse(id, code, data));
}

export function createLoopbackTransport(opts: LoopbackOptions): LoopbackTransport {
  const max = opts.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
  if (!Number.isSafeInteger(max) || max < 1024 || max > MAX_FRAME_BYTES_CEILING) {
    throw new RangeError('maxFrameBytes must be an integer from 1024 to ' + String(MAX_FRAME_BYTES_CEILING));
  }
  const methods = new Map(opts.methods); // a copy: later changes to the caller's map don't apply
  const listeners = new Set<(event: BridgeEvent) => void>();
  const lastSeq = new Map<string, number>();
  let listenerErrors = 0;

  async function serve(text: unknown): Promise<string> {
    await Promise.resolve(); // the far end of a transport never runs inside the sender's call
    if (typeof text !== 'string') return errorText(null, 'invalid_frame');
    if (frameTooLarge(text, max)) return errorText(null, 'frame_too_large', { maxFrameBytes: max });
    const parsed = parse(text);
    if (!parsed.ok) return errorText(null, 'invalid_json');
    const id = readableId(parsed.value);
    if (isPlainObject(parsed.value) && Object.hasOwn(parsed.value, 'v') && parsed.value['v'] !== PROTOCOL_VERSION) {
      return errorText(id, 'unsupported_version', { supported: [PROTOCOL_VERSION] });
    }
    const req = RequestSchema.safeParse(parsed.value);
    if (!req.success) {
      if (!isTooLarge(req.error)) return errorText(id, 'invalid_frame');
      const field = topLevelField(req.error, REQUEST_KEYS);
      return errorText(id, 'field_too_large', field === undefined ? undefined : { field });
    }
    const handler = methods.get(req.data.method);
    if (handler === undefined) return errorText(req.data.id, 'method_not_found');
    const ctx: MethodContext =
      req.data.agentId === undefined ? { id: req.data.id } : { id: req.data.id, agentId: req.data.agentId };
    let result: unknown;
    try {
      result = await handler(req.data.params, ctx);
    } catch {
      return errorText(req.data.id, 'internal_error');
    }
    if (checkJsonValue(result, JSON_LIMITS) !== undefined) return errorText(req.data.id, 'invalid_result');
    const out = serialize({ v: PROTOCOL_VERSION, id: req.data.id, ok: true, result });
    if (out === undefined) return errorText(req.data.id, 'invalid_result');
    if (frameTooLarge(out, max)) return errorText(req.data.id, 'response_too_large', { maxFrameBytes: max });
    return out;
  }

  async function receive(text: unknown): Promise<string> {
    try {
      return await serve(text);
    } catch {
      return errorText(null, 'internal_error');
    }
  }

  /** Client end of a response frame. A bad frame from the server becomes a local error response. */
  function decodeResponse(text: string): BridgeResponse {
    if (frameTooLarge(text, max)) return errorResponse(null, 'response_too_large', { maxFrameBytes: max });
    const parsed = parse(text);
    if (!parsed.ok) return errorResponse(null, 'invalid_json');
    const r = ResponseSchema.safeParse(parsed.value);
    return r.success ? r.data : errorResponse(null, 'invalid_frame');
  }

  async function request(frame: unknown): Promise<BridgeResponse> {
    try {
      const text = serialize(frame);
      if (text === undefined) return errorResponse(null, 'invalid_frame');
      return decodeResponse(await receive(text));
    } catch {
      return errorResponse(null, 'internal_error');
    }
  }

  function rejectEvent(error: z.ZodError): EmitResult {
    return { ok: false, error: isTooLarge(error) ? 'field_too_large' : 'invalid_frame' };
  }

  async function emit(event: unknown): Promise<EmitResult> {
    try {
      // Server end: validate and serialize.
      const checked = EventSchema.safeParse(event);
      if (!checked.success) return rejectEvent(checked.error);
      const text = serialize(checked.data);
      if (text === undefined) return { ok: false, error: 'invalid_frame' };
      if (frameTooLarge(text, max)) return { ok: false, error: 'frame_too_large' };
      await Promise.resolve();
      // Client end: the same checks again on the received text, then the per-agent order.
      if (frameTooLarge(text, max)) return { ok: false, error: 'frame_too_large' };
      const parsed = parse(text);
      if (!parsed.ok) return { ok: false, error: 'invalid_frame' };
      const received = EventSchema.safeParse(parsed.value);
      if (!received.success) return rejectEvent(received.error);
      const ev = received.data;
      const last = lastSeq.get(ev.agentId);
      if (last !== undefined && ev.seq <= last) return { ok: false, error: 'seq_out_of_order' };
      lastSeq.set(ev.agentId, ev.seq);
      let delivered = 0;
      for (const listener of [...listeners]) {
        try {
          // Each subscriber gets its own parse, so one cannot change what another sees.
          listener(EventSchema.parse(JSON.parse(text)));
          delivered += 1;
        } catch {
          listenerErrors += 1;
        }
      }
      return { ok: true, delivered };
    } catch {
      return { ok: false, error: 'invalid_frame' };
    }
  }

  return {
    maxFrameBytes: max,
    request,
    receive,
    emit,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get listenerErrors() {
      return listenerErrors;
    },
  };
}
