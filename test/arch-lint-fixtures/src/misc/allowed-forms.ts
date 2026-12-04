// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Allowed forms for zeryth/arch-imports: plain literals, any ordinary whitespace and line breaks inside import( ),
// relative specifiers that stay inside src/, bare packages, node: builtins that no zone bans, local re-exports.
// arch-lint-expect: none
import { join } from 'node:path';
import type { Stats } from 'node:fs';
import { z } from 'zod';
import './sibling.ts';
import '../engine/clean.ts';
import '../../src/misc/sibling.ts';
void import('./a.ts');
void import ('./b.ts');
void import(
  './c.ts'
);
void import('./d.ts', { with: { type: 'json' } });
export * from './e.ts';
export { f } from './f.ts';
export const local = 1;
export { local as other };
void join;
void z;
declare const s: Stats;
void s;
