// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins fix 1: module specifiers must be plain string literals. Template literals (with or without substitutions), identifiers,
// concatenations, calls and conditionals are rejected; import.source()/import.defer() is not the plain import( form. The last
// line is import x = require(...) (TSImportEqualsDeclaration) escaping src/.
// arch-lint-expect: no-restricted-imports=2, typescript/no-require-imports=1, zeryth/arch-imports=9
declare const name: string;
void import(`node:net`);
void import(`node:${name}`);
void import(name);
void import('node:' + 'vm');
void import(String('node:vm'));
void import(name ? 'a' : 'b');
void import.source('node:vm');
void import.defer('node:vm');
import net = require('../../outside.ts');
void net;
