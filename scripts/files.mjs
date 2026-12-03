// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Shared helper: list repository files (tracked plus untracked-not-ignored).
import { execFileSync } from 'node:child_process';

export function repoFiles(cwd = process.cwd()) {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd,
    encoding: 'utf8',
  });
  return out.split('\0').filter(Boolean);
}
