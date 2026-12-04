// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Config schema (atlas-redesign 2.2 config/, 2.6, 2.7.1 B-1, A-13).
//
// Rules for this file:
// - every object is strict: an unknown key is an error, never ignored;
// - every string and array has a maximum length (a test walks the schema and enforces it);
// - safety-relevant keys are flagged with safety() (B-1). A flag on a node covers its whole subtree,
//   so a key added later under a flagged section is safety-relevant by default;
// - secrets never live here: a provider names its key (keyName), the value comes from env, the OS
//   keyring or the 0600 key file.
import { z } from 'zod';

/** Flag a schema node as safety-relevant (B-1). Read back with safetyKeys(). */
function safety<T extends z.ZodType>(schema: T): T {
  return schema.meta({ safety: true });
}

const ID = /^[a-z][a-z0-9_-]{0,63}$/;
const KEY_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
// A file name inside the config root (hooks/, policy/). No separators: nothing outside the root.
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
// A model id: printable ASCII, no spaces (it ends up in logs and request bodies).
const MODEL_ID = /^[\x21-\x7e]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const LOOPBACK_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]'];
const SECRET_PARAMS: readonly string[] = ['key', 'api_key', 'api-key', 'apikey', 'token', 'access_token'];

function hasControlChar(value: string): boolean {
  for (const ch of value) {
    const c = ch.codePointAt(0) ?? 0;
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
}

/** Why a URL is not acceptable as a base URL or proxy (2.3.2 A-11, 2.6.1 A-14), or undefined if it is. */
export function urlProblem(value: string, opts: { readonly httpsOnly: boolean }): string | undefined {
  // The WHATWG parser forgives what other parsers (and a human reading the file) do not: it strips tabs
  // and newlines, trims control characters, turns a backslash into a slash and accepts "http:localhost".
  // The text that was reviewed must be the text that is parsed, so none of that is let through.
  if (/[\s\\]/u.test(value) || hasControlChar(value)) return 'whitespace, control characters and backslashes are not allowed in a URL';
  if (!/^https?:\/\//.test(value)) return 'must start with http:// or https://';
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return 'not a valid absolute URL';
  }
  if (u.username !== '' || u.password !== '') return 'credentials in a URL are not allowed';
  if (u.hash !== '') return 'a URL fragment is not allowed';
  for (const name of u.searchParams.keys()) {
    if (SECRET_PARAMS.includes(name.toLowerCase())) return 'a key or token in the URL query is not allowed';
  }
  if (u.protocol === 'https:') return undefined;
  if (u.protocol === 'http:' && !opts.httpsOnly && LOOPBACK_HOSTS.includes(u.hostname)) return undefined;
  return opts.httpsOnly ? 'only https is allowed' : 'https is required (plain http only for loopback)';
}

/** The canonical form of a URL that already passed urlProblem(), or the input if it does not parse. */
function canonicalUrl(value: string): string {
  try {
    return new URL(value).href;
  } catch {
    return value;
  }
}

/**
 * A URL string that passed urlProblem(). The stored value is new URL(v).href, never the raw text, so
 * every later reader (egress check, client, log line) sees the one form the parser agrees on.
 */
function url(max: number, opts: { readonly httpsOnly: boolean }): z.ZodString {
  return z
    .string()
    .max(max)
    .superRefine((v, ctx) => {
      const problem = urlProblem(v, opts);
      if (problem !== undefined) ctx.addIssue({ code: 'custom', message: problem });
    })
    .overwrite(canonicalUrl)
    .max(max); // the canonical form (percent-encoding, IDNA) can be longer than the input
}

function uniqueIds(items: ReadonlyArray<{ readonly id: string }>, ctx: z.RefinementCtx): void {
  const seen = new Set<string>();
  for (const [i, item] of items.entries()) {
    if (seen.has(item.id)) ctx.addIssue({ code: 'custom', path: [i, 'id'], message: 'duplicate id' });
    seen.add(item.id);
  }
}

const usd = z.number().min(0).max(1_000_000);

const Price = z.strictObject({
  model: z.string().min(1).max(128).regex(MODEL_ID),
  input: usd,
  output: usd,
  cacheRead: usd.optional(),
  cacheWrite5m: usd.optional(),
  cacheWrite1h: usd.optional(),
  // Provenance of the number. Prices are hand-maintained estimates (LEGAL-09).
  source: url(512, { httpsOnly: true }),
  asOf: z.string().max(10).regex(DATE).refine((d) => {
    const t = Date.parse(d + 'T00:00:00Z');
    return !Number.isNaN(t) && new Date(t).toISOString().startsWith(d);
  }, 'not a real calendar date'),
});

const Provider = z.strictObject({
  id: z.string().max(64).regex(ID),
  kind: z.enum(['anthropic-messages', 'openai-responses', 'openai-chat']),
  baseURL: url(2048, { httpsOnly: false }),
  // The NAME of a key (env var, keyring item or key-file entry). Never the key itself.
  keyName: z.string().max(64).regex(KEY_NAME).optional(),
  prices: z.array(Price).max(256).default(() => []),
});

const Hook = z.strictObject({
  id: z.string().max(64).regex(ID),
  event: z.enum(['pre-tool']),
  // A file in <root>/hooks/ (2.8.1). Not a path.
  command: z.string().max(128).regex(FILE_NAME),
  timeoutMs: z.number().int().min(100).max(60_000).default(5000),
  failMode: z.enum(['closed', 'open']).default('closed'),
});

// Provisional shape: layers are tighten-only (2.8.4) and their order is the array order.
const Layer = z.strictObject({
  id: z.string().max(64).regex(ID),
  command: z.string().max(128).regex(FILE_NAME),
});

const DefaultOverride = z.strictObject({
  toolClass: z.enum(['read', 'write', 'shell', 'mcp']),
  where: z.enum(['inside', 'outside', 'headless']),
  verdict: z.enum(['allow', 'ask', 'deny']),
});

export const ConfigSchema = z.strictObject({
  version: z.literal(1).default(1),

  providers: safety(
    z.array(Provider).max(32).superRefine(uniqueIds).default(() => []),
  ),

  // Egress (2.3.2). The allowlist adds to the provider base URLs; the proxy is the only proxy there is.
  net: z
    .strictObject({
      proxy: safety(url(2048, { httpsOnly: false }).optional()),
      egressAllowlist: safety(z.array(z.string().regex(HOSTNAME).max(253)).max(64).default(() => [])),
    })
    .prefault({}),

  hooks: safety(
    z.array(Hook).max(64).superRefine(uniqueIds).default(() => []),
  ),

  layers: safety(
    z.array(Layer).max(32).superRefine(uniqueIds).default(() => []),
  ),

  // Switches, modes and the default-table overrides (2.4.1, 2.3.3, 2.7.1).
  safety: safety(
    z
      .strictObject({
        denyBlock: z.boolean().default(true),
        hardBlock: z.boolean().default(true),
        secretPatternScan: z.enum(['warn', 'block']).default('warn'),
        defaultOverrides: z.array(DefaultOverride).max(32).default(() => []),
      })
      .prefault({}),
  ),

  // Not safety-relevant: looks only.
  ui: z
    .strictObject({
      theme: z.enum(['auto', 'light', 'dark']).default('auto'),
      showTimestamps: z.boolean().default(false),
    })
    .prefault({}),
});

export type Config = z.output<typeof ConfigSchema>;
export type ConfigInput = z.input<typeof ConfigSchema>;

/** A schema node and where it sits. Array elements are written as "path[]". */
export interface SchemaNode {
  readonly path: string;
  readonly schema: z.core.$ZodType;
}

/**
 * Visit every node of a schema built from the types used in this file. Throws on a type it does
 * not know (so a new kind of node cannot slip past the tests that use this walker).
 * Wrappers (optional, default, prefault) are transparent: they are visited, then their inner node.
 */
export function visitSchema(schema: z.core.$ZodType, visit: (node: SchemaNode) => 'skip' | undefined, path = ''): void {
  if (visit({ path, schema }) === 'skip') return;
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodDefault || schema instanceof z.ZodPrefault) {
    visitSchema(schema.unwrap(), visit, path);
  } else if (schema instanceof z.ZodObject) {
    const shape: Readonly<Record<string, z.core.$ZodType>> = schema.shape;
    for (const [key, child] of Object.entries(shape)) {
      visitSchema(child, visit, path === '' ? key : path + '.' + key);
    }
  } else if (schema instanceof z.ZodArray) {
    visitSchema(schema.element, visit, path + '[]');
  } else if (
    !(
      schema instanceof z.ZodString ||
      schema instanceof z.ZodNumber ||
      schema instanceof z.ZodBoolean ||
      schema instanceof z.ZodEnum ||
      schema instanceof z.ZodLiteral
    )
  ) {
    throw new Error('visitSchema: unsupported schema node at "' + path + '" (' + schema._zod.def.type + ')');
  }
}

/** Dotted paths of the safety-relevant keys (B-1), outermost only, sorted. */
export function safetyKeys(schema: z.core.$ZodType = ConfigSchema): string[] {
  const out: string[] = [];
  visitSchema(schema, ({ path, schema: node }) => {
    if (path !== '' && z.globalRegistry.get(node)?.['safety'] === true) {
      out.push(path);
      return 'skip';
    }
    return undefined;
  });
  return out.sort();
}
