// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import { describe, expect, it } from 'vitest';
import { parseConfigText } from '../../src/config/index.ts';

describe('%YAML directive (F9)', () => {
  it.each(['1.1', '1.0', '1.3', '2.0'])('%YAML %s is refused', (v) => {
    const r = parseConfigText('%YAML ' + v + '\n---\nui: {theme: dark}\n');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.issues[0]?.code).toBe('yaml');
  });

  it('%YAML 1.2 is accepted, and so is no directive', () => {
    expect(parseConfigText('%YAML 1.2\n---\nui: {theme: dark}\n').ok).toBe(true);
    expect(parseConfigText('ui: {theme: dark}\n').ok).toBe(true);
  });

  it('the refusal does not repeat the text', () => {
    const r = parseConfigText('%YAML 1.1\n---\nui: {theme: SECRET-VALUE-9}\n');
    expect(JSON.stringify(r)).not.toMatch(/SECRET-VALUE/);
  });
});
