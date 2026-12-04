// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// oxlint JS plugin "zeryth": AST import check for src/ (security review gate 3, fixes 1 and 3; decision a7fb891e).
//
// no-restricted-imports only sees string-literal specifiers in the spots it knows about. This rule looks at every
// module specifier in the AST instead, and fails closed:
//   - ImportDeclaration, ImportExpression, ExportAllDeclaration, ExportNamedDeclaration (only with a "from" source) and
//     "import x = require(...)": the specifier must be a plain string Literal. TemplateLiteral (even without
//     substitutions), identifiers, concatenations and every other expression are rejected.
//   - oxlint strips ParenthesizedExpression from the plugin AST, so import(('node:net')) arrives as a plain Literal.
//     The form is rejected from the source text instead: what sits between the start of the import expression and the
//     start of its specifier must be exactly `import`, optional whitespace, `(`. Comments, a second "(", import.source(),
//     import.defer() and any other trivia fail that test.
//   - Relative specifiers are resolved against the importing file and must stay inside this zone's src/ directory, so a
//     src to test/ or scripts/ hop is not expressible. (Symlinks are not followed: scripts/lint-personal.mjs already
//     fails the lint on any tracked symlink.)
//   - The specifier deny pattern below is the twin of the "regex" pattern in .oxlintrc.json (data:/blob:/http(s):/file:,
//     anything outside [a-z0-9@._/:-], a leading "/", an empty specifier, and a ".", ".." or empty path segment after the
//     leading run of "./" and "../" segments). It is repeated here so a relative specifier is never resolved in its
//     un-normalised form: the WHATWG URL parser strips tabs/newlines and turns "\" into "/" before resolving. The
//     dot-segment part closes security review gate 5 F2: Node resolves "pkg/../../x" through a package without "exports" to the
//     repository root, so a bare specifier must not carry "..", "." or "//" either. scripts/oxlint-zeryth-arch.test.mjs
//     asserts that every "regex" entry in .oxlintrc.json is exactly "(?i)" + DENY_SPECIFIER_SOURCE.
//   - Self-name imports ("zerythos", "zerythos/x") are rejected: package.json "exports" self-reference aliases a bare
//     name to any path (M4).
//   - The literal's start/end offsets must cut exactly its raw text out of sourceCode.text, or the import is reported
//     (alpha-API drift fails closed instead of skewing the paren check).
//
// Inline disable comments silence JS-plugin diagnostics, so this rule cannot police them itself. scripts/check-arch.mjs
// fails on any eslint-/oxlint-disable comment under src/ (a text scan, not subject to suppression).
//
// Scope: files under <cwd>/src and, for the self-test, <cwd>/test/arch-lint-fixtures/src. Anything else fails closed.
import { dirname, resolve, sep } from 'node:path';

const SELF_NAMES = ['zerythos'];
// Same deny pattern as .oxlintrc.json (Rust regex there, (?i) here as the "i" flag). Written in the common subset of
// Rust and JS regex syntax (no lookaround). Alternatives, in order:
//   ^[\s\S]{257}                        (G3) a specifier of 257 or more characters. First, so a long input is denied at
//                                        position 0: the segment alternative below is quadratic in V8 (1e5 characters took
//                                        7.5 s) and this one is linear. [\s\S] and not ".": "." stops at a line
//                                        terminator, and 100 characters + "\n" + 1e5 characters took 7.5 s again.
//   ^(data|blob|https?|file):            URL schemes
//   [^a-z0-9@._/:-]                      anything outside the allowed characters
//   ^/                                   absolute path
//   ^$                                   empty specifier
//   //                                   empty path segment anywhere
//   (^|/)([^/]*[^/.][^/]*|\.\.\.+)/((.*/)?\.\.?(/|$)|$)
//                                        a real segment (anything but "." or "..") followed later by a "." or ".."
//                                        segment, or by a trailing "/": "pkg/../x", "pkg/./x", "./a/../b", "pkg/".
//                                        A leading run such as "./", "../../", "." or ".." stays allowed.
export const DENY_SPECIFIER_SOURCE =
  '^[\\s\\S]{257}|^(data|blob|https?|file):|[^a-z0-9@._/:-]|^/|^$|//|(^|/)([^/]*[^/.][^/]*|\\.\\.\\.+)/((.*/)?\\.\\.?(/|$)|$)';
const DENY_SPECIFIER = new RegExp(DENY_SPECIFIER_SOURCE, 'i');
const ZONE_ROOTS = ['src', 'test/arch-lint-fixtures/src'];

function inside(root, p) {
  return p === root || p.startsWith(root + sep);
}

function zoneRoot(cwd, filename) {
  for (const z of ZONE_ROOTS) {
    const root = resolve(cwd, z);
    if (inside(root, resolve(filename))) return root;
  }
  return null;
}

const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Module specifiers in src/ must be plain, in-zone string literals (A-24, I1).' },
    schema: [],
  },
  create(context) {
    const text = context.sourceCode.text;
    const filename = context.filename;
    const root = zoneRoot(context.cwd, filename);

    const report = (node, message) => context.report({ node, message: 'zeryth/arch-imports: ' + message });

    const checkSpecifier = (source) => {
      const spec = source.value;
      if (DENY_SPECIFIER.test(spec)) {
        report(source, 'specifier "' + JSON.stringify(spec).slice(1, -1) + '" is outside the allowed pattern [a-z0-9@._/:-], is empty, has 257 or more characters, is a data:/blob:/http(s):/file:/absolute specifier, or has a ".", ".." or empty segment after its leading ./ ../ run');
        return;
      }
      const lower = spec.toLowerCase();
      if (SELF_NAMES.some((n) => lower === n || lower.startsWith(n + '/'))) {
        report(source, 'self-name import "' + spec + '" is banned (package.json "exports" self-reference can alias it to any path)');
        return;
      }
      if (spec === '.' || spec === '..' || spec.startsWith('./') || spec.startsWith('../')) {
        if (root === null) {
          report(source, 'file is not under a known src zone, cannot resolve the relative specifier');
          return;
        }
        if (!inside(root, resolve(dirname(filename), spec))) report(source, 'relative specifier "' + spec + '" resolves outside src/');
      }
    };

    const check = (node, source, dynamic) => {
      if (root === null) {
        report(node, 'file is not under a known src zone (src/ or the self-test fixtures)');
        return;
      }
      if (source === null || source === undefined || source.type !== 'Literal' || typeof source.value !== 'string') {
        report(source ?? node, 'module specifier must be a plain string literal (no template literal, identifier or expression)');
        return;
      }
      // Offsets and raw text must agree (security review gate 4 hardening). The paren check below and every report position rely on
      // source.start/end matching sourceCode.text; the JS-plugin API is alpha, so a drift fails closed here.
      if (typeof source.raw !== 'string' || text.slice(source.start, source.end) !== source.raw) {
        report(node, 'specifier offsets do not match the source text (oxlint AST drift?): refusing to check this import');
        return;
      }
      if (dynamic) {
        const head = text.slice(node.start, source.start);
        // Only spaces, tabs and line feeds/returns may sit between "import", "(" and the literal.
        if (!/^import[ \t\r\n]*\([ \t\r\n]*$/.test(head)) {
          report(node, 'import() must be written exactly as import(<string literal>): parentheses, comments or other tokens around the specifier are rejected');
          return;
        }
      }
      checkSpecifier(source);
    };

    return {
      ImportDeclaration: (n) => check(n, n.source, false),
      ImportExpression: (n) => check(n, n.source, true),
      ExportAllDeclaration: (n) => check(n, n.source, false),
      ExportNamedDeclaration: (n) => {
        if (n.source !== null && n.source !== undefined) check(n, n.source, false);
      },
      TSImportEqualsDeclaration: (n) => {
        const ref = n.moduleReference;
        if (ref?.type === 'TSExternalModuleReference') check(n, ref.expression, false);
      },
    };
  },
};

export default {
  meta: { name: 'zeryth' },
  rules: { 'arch-imports': rule },
};
