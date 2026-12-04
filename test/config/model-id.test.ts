// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import { describe, expect, it } from 'vitest';
import { ConfigSchema } from '../../src/config/index.ts';

describe('model ids are printable ASCII (F8)', () => {
  const price = { input: 1, output: 2, source: 'https://example.com/p', asOf: '2026-12-01' };
  const parse = (model: string): boolean =>
    ConfigSchema.safeParse({ providers: [{ id: 'p', kind: 'openai-chat', baseURL: 'https://example.com', prices: [{ model, ...price }] }] }).success;

  it.each(['claude-sonnet-5', 'gpt-5.1', 'org/model:7b-q4_K_M', 'a@b+c=d'])('accepts %s', (m) => {
    expect(parse(m)).toBe(true);
  });
  it.each(['with space', 'tab\there', 'new\nline', 'nul\0', '\u001b[31mred', 'mödel', 'm‮odel', '​zero-width', 'del\u007f'])(
    'rejects %j',
    (m) => {
      expect(parse(m)).toBe(false);
    },
  );
});
