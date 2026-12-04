// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// arch-lint-gap: oxlint 1.96.0 cannot see any of these. If one starts firing, move it to an enforced fixture.
declare const name: string;
declare const bag: Record<string, unknown>;
void import(name);
const { fetch: aliased } = globalThis;
void aliased;
const root = globalThis;
void root.fetch;
void bag;
void Reflect.get(globalThis, 'fetch');
void import('node:' + 'vm');
void import(`node:${name}`);
const proc = process;
void proc.getBuiltinModule('node:vm');
// A package.json "imports" alias into test/ passes (oxlint matches the specifier text only). None is defined; keep it that way.
import '#test/x';
