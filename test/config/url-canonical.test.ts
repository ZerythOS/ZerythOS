// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import { describe, expect, it } from 'vitest';
import { ConfigSchema, urlProblem } from '../../src/config/index.ts';

function baseURL(value: string): { ok: true; stored: string | undefined } | { ok: false } {
  const r = ConfigSchema.safeParse({ providers: [{ id: 'p', kind: 'openai-chat', baseURL: value }] });
  return r.success ? { ok: true, stored: r.data.providers[0]?.baseURL } : { ok: false };
}

// Strings the WHATWG parser accepts (and rewrites) but that mean something else to another parser.
const DIFFERENTIAL = [
  'http:localhost',
  'http:/localhost:8080',
  'https:example.com',
  'http://localhost\\@evil.test',
  'https://example.com\\@evil.test/',
  ' https://example.com/',
  'https://example.com/\n',
  'https://exam\tple.com/',
  'https://example.com/\u0000',
  'HTTPS://example.com/',
];

describe('URLs are checked as written and stored canonical (C3)', () => {
  it.each(DIFFERENTIAL)('rejects %j', (u) => {
    expect(urlProblem(u, { httpsOnly: false })).toBeDefined();
    expect(baseURL(u).ok).toBe(false);
  });

  it('stores new URL(v).href, not the raw string', () => {
    expect(baseURL('https://API.Example.com')).toEqual({ ok: true, stored: 'https://api.example.com/' });
    expect(baseURL('http://127.0.0.1:80/a/../b')).toEqual({ ok: true, stored: 'http://127.0.0.1/b' });
    expect(baseURL('https://example.com:443/v1?x=1')).toEqual({ ok: true, stored: 'https://example.com/v1?x=1' });
  });

  it('the canonical form is length-capped too', () => {
    // 1000 characters in the input, but each one becomes %C3%A9 (6 characters) in the canonical href.
    const long = 'https://example.com/' + 'é'.repeat(1000);
    expect(long.length).toBeLessThan(2048);
    expect(baseURL(long).ok).toBe(false);
  });
});
