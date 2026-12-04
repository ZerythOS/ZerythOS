// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Pure helpers for the hermetic test environment. No module-level state.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** Variables that must not leak from the developer or CI machine into a test. */
const SCRUBBED_EXACT: readonly string[] = [
  'XDG_RUNTIME_DIR',
  'XDG_CONFIG_DIRS',
  'XDG_DATA_DIRS',
  'NODE_EXTRA_CA_CERTS',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'EDITOR',
  'VISUAL',
  'PAGER',
];
const SCRUBBED_PATTERN = /^(ZERYTH_|(HTTP|HTTPS|ALL|NO)_PROXY$)/i;

export interface HermeticDirs {
  readonly home: string;
  readonly config: string;
  readonly data: string;
  readonly state: string;
  readonly cache: string;
  readonly runtime: string;
}

/** Lay out a fake home under `base` (which must already exist) and create the directories. */
export function makeHermeticDirs(base: string): HermeticDirs {
  const dirs: HermeticDirs = {
    home: join(base, 'home'),
    config: join(base, 'home', '.config'),
    data: join(base, 'home', '.local', 'share'),
    state: join(base, 'home', '.local', 'state'),
    cache: join(base, 'home', '.cache'),
    runtime: join(base, 'run'),
  };
  for (const d of [dirs.home, dirs.config, dirs.data, dirs.state, dirs.cache, dirs.runtime]) mkdirSync(d, { recursive: true, mode: 0o700 });
  return dirs;
}

/** Point HOME and every XDG base directory at `dirs`, and drop ambient variables that change behaviour. */
export function applyHermeticEnv(env: NodeJS.ProcessEnv, dirs: HermeticDirs): void {
  for (const k of Object.keys(env)) {
    if (SCRUBBED_EXACT.includes(k) || SCRUBBED_PATTERN.test(k)) delete env[k];
  }
  env['HOME'] = dirs.home;
  env['XDG_CONFIG_HOME'] = dirs.config;
  env['XDG_DATA_HOME'] = dirs.data;
  env['XDG_STATE_HOME'] = dirs.state;
  env['XDG_CACHE_HOME'] = dirs.cache;
  env['XDG_RUNTIME_DIR'] = dirs.runtime;
}
