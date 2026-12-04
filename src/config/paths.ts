// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// The one config root (A-13): $XDG_CONFIG_HOME/zeryth, or ~/.config/zeryth when XDG_CONFIG_HOME is
// unset or empty. Never derived from the cwd, a project directory or a repo.
import { isAbsolute, join } from 'node:path';

/** The only environment variables this module looks at. Pass process.env or a test object. */
export interface ConfigEnv {
  readonly HOME?: string | undefined;
  readonly XDG_CONFIG_HOME?: string | undefined;
}

export type ConfigRoot = { readonly ok: true; readonly root: string } | { readonly ok: false; readonly error: string };

export const CONFIG_DIR_NAME = 'zeryth';
export const CONFIG_FILE_NAME = 'config.yaml';

function usable(value: string | undefined): value is string {
  return value !== undefined && value !== '';
}

export function resolveConfigRoot(env: ConfigEnv): ConfigRoot {
  const xdg = env.XDG_CONFIG_HOME;
  if (usable(xdg)) {
    // A relative path would make the root depend on the cwd. Refuse instead of guessing.
    if (!isAbsolute(xdg) || xdg.includes('\0')) return { ok: false, error: 'XDG_CONFIG_HOME must be an absolute path' };
    return { ok: true, root: join(xdg, CONFIG_DIR_NAME) };
  }
  const home = env.HOME;
  if (!usable(home)) return { ok: false, error: 'neither XDG_CONFIG_HOME nor HOME is set' };
  if (!isAbsolute(home) || home.includes('\0')) return { ok: false, error: 'HOME must be an absolute path' };
  return { ok: true, root: join(home, '.config', CONFIG_DIR_NAME) };
}
