// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import { describe, expect, it } from 'vitest';
import { parseConfigText } from '../../src/config/index.ts';

function messages(text: string): string {
  const r = parseConfigText(text);
  if (r.ok) throw new Error('expected the config to be rejected');
  return r.issues.map((i) => i.path + ' [' + i.code + '] ' + i.message).join('\n');
}

describe('unknown key names that look like secrets are not echoed (F7)', () => {
  it.each([
    'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'AKIAIOSFODNN7EXAMPLE',
    'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
  ])('%s', (key) => {
    const out = messages('safety:\n  ' + key + ': x\n');
    expect(out).toMatch(/unrecognized_keys/);
    expect(out).toContain('[redacted]');
    expect(out).not.toContain(key.slice(0, 12));
  });

  it('an ordinary typo is still named, so the message stays useful', () => {
    expect(messages('safety:\n  denyBlok: true\n')).toContain('"denyBlok"');
    expect(messages('themes: dark\n')).toContain('"themes"');
  });
});
