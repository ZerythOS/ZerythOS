// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// Pins security review M1: a parenthesised import() argument. no-restricted-imports (checked by hand: it stays silent on the first two
// lines) and tsc see a plain specifier; oxlint strips ParenthesizedExpression, so zeryth/arch-imports rejects the form from the source text.
// arch-lint-expect: zeryth/arch-imports=7
void import(('node:net'));
void import((`node:os`));
void import( ( 'node:net' ) );
void import(
  (
    'node:net'
  )
);
void import(((('node:net'))));
void import(('./ok.ts'), { with: {} });
void import((`./ok.ts`));
