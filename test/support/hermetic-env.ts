// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Pure helpers for the hermetic test environment. No module-level state.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The only environment variable names a test process keeps. Everything else is dropped, so a
 * credential or socket the developer or CI machine happens to export (SSH_AUTH_SOCK, DBUS_*,
 * DOCKER_HOST, *_API_KEY, *_TOKEN, npm_config_*, vendor prefixes, ...) is never visible to a test.
 * A scrub list would miss the next one; an allowlist fails closed.
 */
export const HERMETIC_ENV_ALLOWLIST: readonly string[] = [
  // The shell and the toolchain: needed to find node and run child tools.
  'PATH', 'TMPDIR', 'TZ', 'LANG', 'LANGUAGE', 'TERM', 'COLORTERM', 'NO_COLOR', 'FORCE_COLOR', 'CI',
  // Set by vitest and vite for the test process itself.
  'NODE_ENV', 'BASE_URL', 'DEV', 'MODE', 'PROD', 'SSR', 'TEST', 'COLOR', 'FORCE_TTY',
  // Set by this file.
  'HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR',
];
/** Prefixes that are allowed as a family: locale (LC_*) and vitest's own VITEST, VITEST_POOL_ID, ... */
const ALLOWED_PATTERN = /^(LC_[A-Z_]+|VITEST(_[A-Z_]+)?)$/;

export function isAllowedEnvName(name: string): boolean {
  return HERMETIC_ENV_ALLOWLIST.includes(name) || ALLOWED_PATTERN.test(name);
}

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

/** Point HOME and every XDG base directory at `dirs`, and drop every variable that is not allowlisted. */
export function applyHermeticEnv(env: NodeJS.ProcessEnv, dirs: HermeticDirs): void {
  for (const k of Object.keys(env)) {
    if (!isAllowedEnvName(k)) delete env[k];
  }
  env['HOME'] = dirs.home;
  env['XDG_CONFIG_HOME'] = dirs.config;
  env['XDG_DATA_HOME'] = dirs.data;
  env['XDG_STATE_HOME'] = dirs.state;
  env['XDG_CACHE_HOME'] = dirs.cache;
  env['XDG_RUNTIME_DIR'] = dirs.runtime;
}
