// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Config loader (A-13). Reads exactly one file: <root>/config.yaml, where the root comes from
// resolveConfigRoot(env). It never looks at the cwd, a project directory, a repo .zeryth/ or a repo
// .env. No module-level state, no process.exit: it returns a result and the caller decides.
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { LineCounter, type Node, isAlias, isMap, isPair, isScalar, isSeq, parseDocument, type YAMLError } from 'yaml';
import { CONFIG_ISSUE_CODES, CONFIG_ISSUE_MESSAGES, type Config, type ConfigIssueCode, ConfigSchema } from './schema.ts';
import { CONFIG_FILE_NAME, type ConfigEnv, type PhysicalPath, resolveConfigRoot } from './paths.ts';

/** Largest config file accepted (bytes). A real config is a few KiB. */
export const MAX_CONFIG_BYTES = 256 * 1024;
/** Deepest YAML nesting accepted. The schema itself nests four levels. */
export const MAX_YAML_DEPTH = 16;

const MAX_ISSUES = 50;
const MAX_MESSAGE = 300;

export interface ConfigIssue {
  /** Dotted path into the config ("providers[0].baseURL"), or "" for the file as a whole. */
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export type ConfigParse =
  | { readonly ok: true; readonly config: Config }
  | { readonly ok: false; readonly issues: readonly ConfigIssue[] };

export type ConfigLoad =
  | { readonly ok: true; readonly config: Config; readonly source: 'file' | 'defaults'; readonly root: string }
  | { readonly ok: false; readonly issues: readonly ConfigIssue[] };

/** File access, injectable so tests can see exactly which paths are read. */
export type FileRead =
  | { readonly kind: 'ok'; readonly text: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'error'; readonly code: string; readonly message: string };

export interface ConfigFs {
  readRegularFile(path: string, maxBytes: number): FileRead;
}

function errno(e: unknown): string {
  if (typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string') return e.code;
  return 'UNKNOWN';
}

export const nodeConfigFs: ConfigFs = {
  readRegularFile(path, maxBytes) {
    let fd: number;
    try {
      // O_NONBLOCK: opening a FIFO read-only would otherwise block until a writer shows up, and
      // never return. O_NOCTTY: a terminal device must not become the controlling terminal.
      fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY);
    } catch (e) {
      const code = errno(e);
      if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing' };
      return { kind: 'error', code: 'read-error', message: 'cannot open config file (' + code + ')' };
    }
    try {
      const st = fstatSync(fd);
      if (!st.isFile()) return { kind: 'error', code: 'not-a-file', message: 'config path is not a regular file' };
      if (st.size > maxBytes) return { kind: 'error', code: 'too-large', message: 'config file is larger than ' + String(maxBytes) + ' bytes' };
      // Read at most maxBytes + 1, so a file that grows (or lies about its size) is still caught.
      const buf = Buffer.alloc(maxBytes + 1);
      let len = 0;
      while (len < buf.length) {
        const n = readSync(fd, buf, len, buf.length - len, null);
        if (n === 0) break;
        len += n;
      }
      if (len > maxBytes) return { kind: 'error', code: 'too-large', message: 'config file is larger than ' + String(maxBytes) + ' bytes' };
      try {
        return { kind: 'ok', text: new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, len)) };
      } catch {
        return { kind: 'error', code: 'not-utf8', message: 'config file is not valid UTF-8' };
      }
    } catch (e) {
      return { kind: 'error', code: 'read-error', message: 'cannot read config file (' + errno(e) + ')' };
    } finally {
      closeSync(fd);
    }
  },
};

function clip(s: string): string {
  return s.length > MAX_MESSAGE ? s.slice(0, MAX_MESSAGE) + '...' : s;
}

/**
 * A key name that looks like a credential someone pasted in the wrong place (as a key instead of a
 * value): a known vendor prefix, or a long run of token characters mixing letters and digits.
 */
function looksSecret(name: string): boolean {
  if (/^(sk-|pk-|rk-|ghp_|gho_|ghu_|ghs_|github_pat_|glpat-|xox[abprs]-|AKIA|ASIA|AIza|eyJ|npm_|hf_)/.test(name)) return true;
  return name.length >= 20 && /^[A-Za-z0-9_+/=.-]+$/.test(name) && /[A-Za-z]/.test(name) && /\d/.test(name);
}

/** zod names every unknown key in its message; a key that looks like a secret is not echoed back. */
function issueMessage(i: { readonly code: string; readonly message: string; readonly keys?: readonly string[] }): string {
  if (i.code === 'unrecognized_keys' && i.keys !== undefined) {
    const names = i.keys.map((k) => (looksSecret(k) ? '[redacted]' : JSON.stringify(k.length > 64 ? k.slice(0, 64) + '...' : k)));
    return 'Unrecognized key' + (names.length === 1 ? ': ' : 's: ') + names.join(', ');
  }
  return i.message;
}

/**
 * The output code of a zod issue (B-2). zod reports a refine as `custom`; a refine in schema.ts names its code in
 * params.code. That name is used only when the issue is `custom` and the name is in CONFIG_ISSUE_CODES, so a typo or a
 * future refine cannot invent an output code. Anything else keeps zod's own code (unnamed customs stay `custom`).
 */
export function namedIssueCode(i: { readonly code: string; readonly params?: unknown }): ConfigIssueCode | undefined {
  if (i.code !== 'custom') return undefined;
  const p = i.params;
  if (typeof p !== 'object' || p === null || !('code' in p)) return undefined;
  return CONFIG_ISSUE_CODES.find((c) => c === p.code);
}

function formatPath(path: ReadonlyArray<PropertyKey>): string {
  let out = '';
  for (const p of path) {
    if (typeof p === 'number') out += '[' + String(p) + ']';
    else out += (out === '' ? '' : '.') + (typeof p === 'symbol' ? p.toString() : p);
  }
  return out;
}

function yamlIssue(message: string): ConfigIssue {
  return { path: '', code: 'yaml', message };
}

const FIXED_YAML_MESSAGES: Partial<Record<string, string>> = {
  MULTIPLE_DOCS: 'more than one YAML document',
  DUPLICATE_KEY: 'duplicate mapping key',
  RESOURCE_EXHAUSTION: 'YAML nesting is too deep',
  TAG_RESOLVE_FAILED: 'unsupported YAML tag',
};

/** Fixed, value-free message for a yaml error or warning: only the error code and the line number. */
function yamlProblem(e: YAMLError, isWarning: boolean): ConfigIssue {
  const line = e.linePos?.[0].line;
  const where = typeof line === 'number' ? ' (line ' + String(line) + ')' : '';
  // An unknown tag is only a warning in yaml (the node stays a plain string), so it is refused here.
  if (isWarning) return yamlIssue(e.code === 'TAG_RESOLVE_FAILED' ? 'unsupported YAML tag' + where : 'invalid YAML' + where);
  const fixed = FIXED_YAML_MESSAGES[e.code];
  if (fixed !== undefined) return yamlIssue(fixed + (e.code === 'MULTIPLE_DOCS' ? '' : where));
  return yamlIssue('invalid YAML (' + e.code + ')' + where);
}

/**
 * yaml has no depth option and counts aliases only while converting, so both are enforced here, on the
 * parsed node tree and before any conversion to a JS value. Iterative on purpose: the walk itself must
 * not overflow the stack on hostile input. Depth counts nested collections; the root mapping is level 1.
 * Duplicate mapping keys are found here too, with a Set (linear): yaml's own uniqueKeys check compares
 * every key with every other one, which is quadratic and takes seconds on a 256 KiB file of unique keys.
 * A key counts by its string form, since that is what the conversion to a JS object would collapse.
 */
function checkTree(root: Node | null, lines: LineCounter): ConfigIssue | undefined {
  const stack: Array<{ node: unknown; depth: number }> = [{ node: root, depth: 0 }];
  for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
    const { node } = top;
    if (isAlias(node)) return yamlIssue('YAML aliases are not allowed');
    if (isPair(node)) {
      stack.push({ node: node.key, depth: top.depth }, { node: node.value, depth: top.depth });
    } else if (isMap(node) || isSeq(node)) {
      if (top.depth + 1 > MAX_YAML_DEPTH) return yamlIssue('YAML nesting is deeper than ' + String(MAX_YAML_DEPTH) + ' levels');
      const seen = isMap(node) ? new Set<string>() : undefined;
      for (const item of node.items) {
        if (seen !== undefined && isPair(item) && isScalar(item.key)) {
          const key = String(item.key.value);
          if (seen.has(key)) {
            const at = item.key.range?.[0];
            const line = at === undefined ? undefined : lines.linePos(at).line;
            return yamlIssue('duplicate mapping key' + (line === undefined ? '' : ' (line ' + String(line) + ')'));
          }
          seen.add(key);
        }
        stack.push({ node: item, depth: top.depth + 1 });
      }
    }
  }
  return undefined;
}

/**
 * Parse config text. Pure. YAML is read with the core schema only (no custom tags, no merge keys),
 * aliases are refused outright (so there is no anchor bomb), nesting is bounded, a duplicate key is an
 * error, then the zod schema (strict, bounded) decides. Empty text gives the defaults.
 */
export function parseConfigText(text: string): ConfigParse {
  if (Buffer.byteLength(text, 'utf8') > MAX_CONFIG_BYTES) {
    return { ok: false, issues: [{ path: '', code: 'too-large', message: 'config text is larger than ' + String(MAX_CONFIG_BYTES) + ' bytes' }] };
  }
  let value: unknown;
  try {
    // Core schema (the yaml default), YAML 1.2 only: merge keys off, no YAML 1.1 tags (!!binary, !!set,
    // ...), no custom tags, mapping keys must be strings, duplicate keys are errors (checkTree). Only the first
    // document is composed; a second one is an error (MULTIPLE_DOCS). Not logLevel 'silent': that
    // switch also turns the MULTIPLE_DOCS error off. parseDocument never prints, it only collects.
    const lineCounter = new LineCounter();
    const doc = parseDocument(text, {
      schema: 'core',
      version: '1.2',
      merge: false,
      resolveKnownTags: false,
      customTags: null,
      uniqueKeys: false, // checked in checkTree: yaml's own check is O(n^2)
      stringKeys: true,
      strict: true,
      intAsBigInt: false,
      prettyErrors: true,
      logLevel: 'error',
      lineCounter,
    });
    // A %YAML directive can switch the document to another version (1.1 has different scalar rules,
    // e.g. yes/no/on/off as booleans). Only 1.2 is accepted; no directive means 1.2 (option above).
    if (doc.directives.yaml.explicit === true && doc.directives.yaml.version !== '1.2') {
      return { ok: false, issues: [yamlIssue('only YAML 1.2 is accepted')] };
    }
    const problem = doc.errors[0] ?? doc.warnings[0];
    if (problem !== undefined) return { ok: false, issues: [yamlProblem(problem, doc.errors.length === 0)] };
    const treeIssue = checkTree(doc.contents, lineCounter);
    if (treeIssue !== undefined) return { ok: false, issues: [treeIssue] };
    // maxAliasCount 0 is the backstop: any alias that slipped past checkTree throws instead of expanding.
    value = doc.toJS({ maxAliasCount: 0 });
  } catch {
    return { ok: false, issues: [yamlIssue('config file is not valid YAML')] };
  }
  const doc = value ?? {};
  if (typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, issues: [{ path: '', code: 'not-a-mapping', message: 'the config file must be a mapping' }] };
  }
  const parsed = ConfigSchema.safeParse(doc);
  if (parsed.success) return { ok: true, config: parsed.data };
  return {
    ok: false,
    issues: parsed.error.issues.slice(0, MAX_ISSUES).map((i) => {
      const code = namedIssueCode(i);
      // A named code has one fixed message: nothing from the input reaches it.
      if (code !== undefined) return { path: formatPath(i.path), code, message: CONFIG_ISSUE_MESSAGES[code] };
      return { path: formatPath(i.path), code: i.code, message: clip(issueMessage(i)) };
    }),
  };
}

export interface LoadConfigOptions {
  /** Environment to resolve the root from. Pass process.env. */
  readonly env: ConfigEnv;
  /** The config root, already resolved to its physical form at startup. When given, the environment is not consulted for it. */
  readonly root?: PhysicalPath;
  /** File access. Defaults to node:fs. */
  readonly fs?: ConfigFs;
}

/** Load the config from the root, or the defaults when there is no config.yaml. */
export function loadConfig(opts: LoadConfigOptions): ConfigLoad {
  const root = opts.root === undefined ? resolveConfigRoot(opts.env) : { ok: true as const, root: opts.root };
  if (!root.ok) return { ok: false, issues: [{ path: '', code: 'root', message: root.error }] };
  const read = (opts.fs ?? nodeConfigFs).readRegularFile(join(root.root, CONFIG_FILE_NAME), MAX_CONFIG_BYTES);
  if (read.kind === 'error') return { ok: false, issues: [{ path: '', code: read.code, message: read.message }] };
  const parsed = parseConfigText(read.kind === 'ok' ? read.text : '');
  if (!parsed.ok) return parsed;
  return { ok: true, config: parsed.config, source: read.kind === 'ok' ? 'file' : 'defaults', root: root.root };
}
