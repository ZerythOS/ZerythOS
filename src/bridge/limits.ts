// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Bridge protocol limits (atlas-redesign 3.3, A-23). Every string and array in the Bridge schemas has a
// maximum, and a transport has a maximum frame size. Raw bodies travel by blob reference, never inline,
// so the per-string cap is far below the frame cap.

/** Protocol version carried as `v` in every frame. Bumped on any incompatible change. */
export const PROTOCOL_VERSION = 1;

/** Default maximum size of one serialized frame, in UTF-8 bytes (A-23: 8 MiB). */
export const DEFAULT_MAX_FRAME_BYTES = 8 * 1024 * 1024;
/** Upper bound for a configured frame size. A transport refuses a larger setting. */
export const MAX_FRAME_BYTES_CEILING = 64 * 1024 * 1024;

/** Request and response id: 1..128 characters from [A-Za-z0-9._:-]. */
export const MAX_ID_CHARS = 128;
/** Agent id (AgentRef.agentId, assigned by the host): same alphabet and length as an id. */
export const MAX_AGENT_ID_CHARS = 128;
/** Method name and event type: dotted lowerCamel segments, 1..64 characters. */
export const MAX_NAME_CHARS = 64;
/** Error message text (fixed strings written by ZerythOS, never echoed input). */
export const MAX_ERROR_MESSAGE_CHARS = 1024;

/** Limits for the free-form JSON payloads (`params`, `result`, `data`, `error.data`). */
export interface JsonLimits {
  /** Nesting depth; a scalar at the top is depth 0. */
  readonly maxDepth: number;
  /** Characters (UTF-16 code units) in one string value. */
  readonly maxStringChars: number;
  /** Characters in one object key. */
  readonly maxKeyChars: number;
  /** Items in one array. */
  readonly maxArrayItems: number;
  /** Keys in one object. */
  readonly maxObjectKeys: number;
  /** Values (scalars, arrays and objects) in the whole payload. Bounds the work a check can be made to do. */
  readonly maxNodes: number;
}

export const JSON_LIMITS: JsonLimits = Object.freeze({
  maxDepth: 32,
  maxStringChars: 1024 * 1024,
  maxKeyChars: 256,
  maxArrayItems: 10_000,
  maxObjectKeys: 1_000,
  maxNodes: 100_000,
});
