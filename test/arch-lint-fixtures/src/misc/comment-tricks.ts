// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins security review M2: comments, CR-only and U+2028 line terminators between import, ( and the specifier.
// The text-regex check these used to slip past is gone; zeryth/arch-imports compares the source text between
// the start of the import expression and the start of its specifier and fails closed on anything but whitespace.
// arch-lint-expect: no-restricted-imports=5, zeryth/arch-imports=9
void import /*c*/ (`node:net`);
void import /*c*/ ('node:net');
void import(/*c*/ 'node:net');
void import(/*c*/ `node:net`);
void import // c(`node:net`);
void import // c (`node:net`);
void import( // c'node:net');
void import( // c 'node:net');
void import/**/('node:net');
