// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Bounded JSON values for the free-form Bridge payloads (`params`, `result`, `data`, `error.data`).
//
// A value passes only if it is plain JSON data that survives JSON.stringify/JSON.parse unchanged in kind:
// null, booleans, finite numbers, strings, arrays with Array.prototype and objects with Object.prototype
// or a null prototype, whose own keys are all enumerable string-keyed data properties. Class instances,
// functions, getters, symbols, bigint, undefined, holes and non-finite numbers are rejected (atlas-redesign
// 3.3: no callbacks, closures, class instances or shared objects across the boundary). A key "__proto__"
// is rejected too: JSON.parse makes it an own property, and a later spread or Object.assign would turn it
// into a prototype change.
//
// The walk is iterative and stops at the first problem; every container is size-checked before its
// children are visited, so the work is bounded by the limits, not by the input.
import { JSON_LIMITS, type JsonLimits } from './limits.ts';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface JsonProblem {
  /** too_large: a cap was exceeded (A-23). invalid: not plain JSON data. */
  readonly reason: 'too_large' | 'invalid';
  /** Fixed text naming the rule. Never contains input. */
  readonly rule: string;
}

function tooLarge(rule: string): JsonProblem {
  return { reason: 'too_large', rule };
}

function invalid(rule: string): JsonProblem {
  return { reason: 'invalid', rule };
}

/** The first reason `value` is not a bounded plain JSON value, or undefined if it is one. */
export function checkJsonValue(value: unknown, limits: JsonLimits = JSON_LIMITS): JsonProblem | undefined {
  const stack: Array<{ readonly value: unknown; readonly depth: number }> = [{ value, depth: 0 }];
  let nodes = 0;
  for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
    nodes += 1;
    if (nodes > limits.maxNodes) return tooLarge('too many values');
    const v = top.value;
    if (v === null || typeof v === 'boolean') continue;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return invalid('non-finite number');
      continue;
    }
    if (typeof v === 'string') {
      if (v.length > limits.maxStringChars) return tooLarge('string too long');
      continue;
    }
    if (typeof v !== 'object') return invalid('not a JSON value');
    const depth = top.depth + 1;
    if (Array.isArray(v)) {
      if (Object.getPrototypeOf(v) !== Array.prototype) return invalid('array subclass');
      if (v.length > limits.maxArrayItems) return tooLarge('array too long');
      if (depth > limits.maxDepth) return tooLarge('nesting too deep');
      const items: readonly unknown[] = v;
      for (let i = 0; i < items.length; i++) {
        if (!Object.hasOwn(items, i)) return invalid('sparse array');
        stack.push({ value: items[i], depth });
      }
      continue;
    }
    const proto: unknown = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return invalid('not a plain object');
    const keys = Reflect.ownKeys(v);
    if (keys.length > limits.maxObjectKeys) return tooLarge('too many keys');
    if (depth > limits.maxDepth) return tooLarge('nesting too deep');
    for (const key of keys) {
      if (typeof key !== 'string') return invalid('symbol key');
      if (key.length > limits.maxKeyChars) return tooLarge('key too long');
      if (key === '__proto__') return invalid('__proto__ key');
      const d = Object.getOwnPropertyDescriptor(v, key);
      if (d === undefined || d.enumerable !== true || !('value' in d)) return invalid('not a data property');
      const child: unknown = d.value;
      stack.push({ value: child, depth });
    }
  }
  return undefined;
}

/**
 * UTF-8 byte length of `s` as TextEncoder would encode it (a lone surrogate counts as U+FFFD, 3 bytes).
 * Stops counting once the result exceeds `stopAbove`, so an oversize frame costs at most that much work.
 */
export function utf8Length(s: string, stopAbove = Number.POSITIVE_INFINITY): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1); // NaN past the end
      if (next >= 0xdc00 && next <= 0xdfff) {
        n += 4;
        i += 1;
      } else {
        n += 3;
      }
    } else n += 3;
    if (n > stopAbove) return n;
  }
  return n;
}
