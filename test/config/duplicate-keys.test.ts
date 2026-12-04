// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import { describe, expect, it } from 'vitest';
import { MAX_CONFIG_BYTES, parseConfigText } from '../../src/config/index.ts';

function reasons(text: string): string {
  const r = parseConfigText(text);
  if (r.ok) throw new Error('expected the config to be rejected');
  return r.issues.map((i) => i.path + ' [' + i.code + '] ' + i.message).join('\n');
}

describe('duplicate keys (C2)', () => {
  it('256 KiB of unique keys is handled in under 2 s (no quadratic key check)', () => {
    let text = '';
    for (let i = 0; text.length < MAX_CONFIG_BYTES - 16; i++) text += 'k' + i.toString(36) + ': 0\n';
    const started = Date.now();
    const r = parseConfigText(text);
    expect(Date.now() - started).toBeLessThan(2000);
    // Unique but unknown keys: the schema, not the parser, says no.
    expect(r.ok).toBe(false);
    expect(reasons(text)).toMatch(/unrecognized_keys/);
  });

  it('a top-level duplicate is rejected with its line', () => {
    expect(reasons('safety: {}\nui: {}\nui: {}\n')).toMatch(/\[yaml\] duplicate mapping key \(line 3\)/);
  });

  it('a nested duplicate is rejected', () => {
    expect(reasons('safety:\n  denyBlock: true\n  denyBlock: false\n')).toMatch(/\[yaml\] duplicate mapping key \(line 3\)/);
  });

  it('a duplicate inside a sequence item is rejected', () => {
    expect(reasons('providers:\n  - id: a\n    id: b\n')).toMatch(/\[yaml\] duplicate mapping key/);
  });

  it('keys that become the same string are duplicates', () => {
    expect(reasons('1: a\n"1": b\n')).toMatch(/\[yaml\] duplicate mapping key/);
  });

  it('the same key in two different mappings is fine', () => {
    const r = parseConfigText('safety:\n  denyBlock: true\nui:\n  showTimestamps: true\nhooks:\n  - id: a\n    event: pre-tool\n    command: a.sh\n  - id: b\n    event: pre-tool\n    command: b.sh\n');
    expect(r.ok).toBe(true);
  });

  it('the error does not repeat the key', () => {
    expect(reasons('SECRET-KEY-1: 1\nSECRET-KEY-1: 2\n')).not.toMatch(/SECRET-KEY/);
  });
});
