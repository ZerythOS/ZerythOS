// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
export {
  DEFAULT_MAX_FRAME_BYTES,
  JSON_LIMITS,
  type JsonLimits,
  MAX_AGENT_ID_CHARS,
  MAX_ERROR_MESSAGE_CHARS,
  MAX_FRAME_BYTES_CEILING,
  MAX_ID_CHARS,
  MAX_NAME_CHARS,
  PROTOCOL_VERSION,
} from './limits.ts';
export { type JsonProblem, type JsonValue, checkJsonValue, utf8Length } from './json-value.ts';
export {
  AgentIdSchema,
  BOUNDED_JSON_META,
  type BridgeError,
  type BridgeEvent,
  type BridgeRequest,
  type BridgeResponse,
  type BridgeResponseError,
  type BridgeResponseOk,
  ERROR_CODES,
  type ErrorCode,
  ErrorSchema,
  EventSchema,
  EventTypeSchema,
  IdSchema,
  JsonValueSchema,
  MethodSchema,
  RequestSchema,
  ResponseErrorSchema,
  ResponseOkSchema,
  ResponseSchema,
  VersionSchema,
} from './schema.ts';
export {
  type EmitError,
  type EmitResult,
  type LoopbackOptions,
  type LoopbackTransport,
  type MethodContext,
  type MethodHandler,
  createLoopbackTransport,
  errorResponse,
} from './loopback.ts';
