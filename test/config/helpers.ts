// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, resolveConfigRoot, type ConfigLoad } from '../../src/config/index.ts';

/** The config root for the current (hermetic) test environment. */
export function testRoot(): string {
  const r = resolveConfigRoot(process.env);
  if (!r.ok) throw new Error(r.error);
  return r.root;
}

/** Write <root>/config.yaml for the current test. */
export function writeConfig(text: string): string {
  const root = testRoot();
  mkdirSync(root, { recursive: true });
  const file = join(root, 'config.yaml');
  writeFileSync(file, text);
  return file;
}

export function load(): ConfigLoad {
  return loadConfig({ env: process.env });
}

export const VALID_YAML = `
version: 1
providers:
  - id: hosted
    kind: anthropic-messages
    baseURL: https://api.example.com/v1
    keyName: HOSTED_API_KEY
    prices:
      - model: model-a
        input: 3
        output: 15
        cacheRead: 0.3
        source: https://example.com/pricing
        asOf: 2026-12-01
  - id: local
    kind: openai-chat
    baseURL: http://127.0.0.1:11434/v1
net:
  egressAllowlist: [api.example.com]
hooks:
  - id: audit
    event: pre-tool
    command: audit-hook.sh
    timeoutMs: 2000
layers:
  - id: tighten
    command: layer.sh
safety:
  secretPatternScan: block
ui:
  theme: dark
`;
