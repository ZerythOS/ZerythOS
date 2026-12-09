// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Bridge protocol envelopes (atlas-redesign 3.3). Everything that crosses the Bridge is plain JSON
// validated by these schemas:
//   Request  {v, id, method, agentId?, params}
//   Response {v, id, ok: true, result} | {v, id, ok: false, error}
//   Event    {v, seq, agentId, type, data}
//
// Rules for this file:
// - every object is strict: an unknown key is an error, never ignored or stripped;
// - every string and array has a maximum (A-23); the free-form payloads are bounded JSON values
//   (json-value.ts); a test walks the schemas and enforces both;
// - `v` is the protocol version, a literal: a frame of another version is rejected, never coerced;
// - identity is assigned, never claimed (I9, A-21). No envelope has a caller identity, sender, role or
//   channel field. Request.agentId names the agent a request is addressed to (a selector chosen by the
//   operator's client), not who is asking; Event.agentId is stamped by the host. Adding a field that a
//   caller fills in about itself needs a Vera review.
import { z } from 'zod';
import { type JsonValue, checkJsonValue } from './json-value.ts';
import {
  JSON_LIMITS,
  MAX_AGENT_ID_CHARS,
  MAX_ERROR_MESSAGE_CHARS,
  MAX_ID_CHARS,
  MAX_NAME_CHARS,
  PROTOCOL_VERSION,
} from './limits.ts';

/** Marker on the bounded JSON value schema, read back by the schema walker in the tests. */
export const BOUNDED_JSON_META = 'bridgeBoundedJson';

/** A bounded plain JSON value (json-value.ts). Issues carry params.bridge = 'too_large' | 'invalid'. */
export const JsonValueSchema = z
  .custom<JsonValue>()
  .superRefine((value, ctx) => {
    const problem = checkJsonValue(value, JSON_LIMITS);
    if (problem !== undefined) {
      ctx.addIssue({ code: 'custom', message: problem.rule, params: { bridge: problem.reason } });
    }
  })
  .meta({ [BOUNDED_JSON_META]: true });

const TOKEN = /^[A-Za-z0-9._:-]+$/;
// Dotted lowerCamel segments: "session.list", "approval.answer", "model.response".
const NAME = /^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)*$/;

export const VersionSchema = z.literal(PROTOCOL_VERSION);
// zod 4 runs the remaining checks after a failed one unless it aborts. `abort: true` on the length cap
// keeps the pattern off an oversize string: on megabytes of text NAME's repeated group makes V8's regexp
// engine throw RangeError instead of returning an issue.
export const IdSchema = z.string().min(1).max(MAX_ID_CHARS, { abort: true }).regex(TOKEN);
export const AgentIdSchema = z.string().min(1).max(MAX_AGENT_ID_CHARS, { abort: true }).regex(TOKEN);
export const MethodSchema = z.string().min(1).max(MAX_NAME_CHARS, { abort: true }).regex(NAME);
export const EventTypeSchema = z.string().min(1).max(MAX_NAME_CHARS, { abort: true }).regex(NAME);

/**
 * Transport and dispatch error codes. Application-level errors of individual methods are not defined
 * yet (P1, with the method table).
 */
export const ERROR_CODES = [
  'frame_too_large',
  'invalid_json',
  'invalid_frame',
  'field_too_large',
  'unsupported_version',
  'method_not_found',
  'invalid_result',
  'response_too_large',
  'internal_error',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ErrorSchema = z.strictObject({
  code: z.enum(ERROR_CODES),
  message: z.string().min(1).max(MAX_ERROR_MESSAGE_CHARS),
  data: JsonValueSchema.optional(),
});

export const RequestSchema = z.strictObject({
  v: VersionSchema,
  id: IdSchema,
  method: MethodSchema,
  agentId: AgentIdSchema.optional(),
  params: JsonValueSchema,
});

export const ResponseOkSchema = z.strictObject({
  v: VersionSchema,
  id: IdSchema,
  ok: z.literal(true),
  result: JsonValueSchema,
});

/** id is null when the request's own id could not be read (oversize frame, bad JSON, bad id). */
export const ResponseErrorSchema = z.strictObject({
  v: VersionSchema,
  id: IdSchema.nullable(),
  ok: z.literal(false),
  error: ErrorSchema,
});

export const ResponseSchema = z.discriminatedUnion('ok', [ResponseOkSchema, ResponseErrorSchema]);

export const EventSchema = z.strictObject({
  v: VersionSchema,
  /** Per-agent, strictly increasing. */
  seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  agentId: AgentIdSchema,
  type: EventTypeSchema,
  data: JsonValueSchema,
});

export type BridgeRequest = z.infer<typeof RequestSchema>;
export type BridgeResponse = z.infer<typeof ResponseSchema>;
export type BridgeResponseOk = z.infer<typeof ResponseOkSchema>;
export type BridgeResponseError = z.infer<typeof ResponseErrorSchema>;
export type BridgeError = z.infer<typeof ErrorSchema>;
export type BridgeEvent = z.infer<typeof EventSchema>;

/** True if a failed parse failed (at least partly) on a size cap: a string, array or payload too large. */
export function isTooLarge(error: z.ZodError): boolean {
  return error.issues.some((i) => {
    if (i.code === 'too_big') return true;
    if (i.code !== 'custom') return false;
    const reason: unknown = i.params?.['bridge'];
    return reason === 'too_large';
  });
}

/** The top-level envelope key a failed parse points at, if it is one of the schema's own keys. */
export function topLevelField(error: z.ZodError, keys: readonly string[]): string | undefined {
  for (const issue of error.issues) {
    const head = issue.path[0];
    if (typeof head === 'string' && keys.includes(head)) return head;
  }
  return undefined;
}
