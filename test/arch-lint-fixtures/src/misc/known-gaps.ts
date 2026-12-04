// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// arch-lint-gap: oxlint 1.96.0 cannot see any of these. If one starts firing, move it to an enforced fixture.
// (Non-literal and template-literal import() specifiers are now rejected by zeryth/arch-imports: see specifier-forms.ts and template-import.ts;
// the #imports alias is in hash-alias-ban.ts. What is left here is evasion of the global and builtin-access bans, tracked by A-12 and I10.)
declare const bag: Record<string, unknown>;
const { fetch: aliased } = globalThis;
void aliased;
const root = globalThis;
void root.fetch;
void bag;
void Reflect.get(globalThis, 'fetch');
const proc = process;
void proc.getBuiltinModule('node:vm');
