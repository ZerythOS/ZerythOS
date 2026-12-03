// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Hermetic / personal-identifier lint. Fails on absolute home paths, email addresses
// (except GitHub noreply and example domains) and any term in the optional denylist.
// Extra terms: env ZERYTH_LINT_DENY, comma separated, matched case-insensitively.
import { lstatSync, readFileSync } from 'node:fs';
import { repoFiles } from './files.mjs';

// Character classes keep these patterns from matching their own source text.
const RULES = [
  ['absolute unix home path', /[/]hom[e][/][A-Za-z_][\w.-]*/],
  ['absolute macOS home path', /[/]User[s][/][A-Za-z_][\w.-]*/],
  ['absolute windows home path', /[A-Za-z]:\\User[s]\\/i],
  ['tilde-user path', /(^|\s)~[a-z_][\w-]*[/]/],
];
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g;
const EMAIL_OK = /(@users\.noreply\.github\.com|@example\.(com|org|net))$/i;

const deny = (process.env.ZERYTH_LINT_DENY ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

const problems = [];
for (const f of repoFiles()) {
  // Fail closed on anything that is not a regular file (symlinks, submodule dirs).
  if (!lstatSync(f).isFile()) { problems.push(f + ' not a regular file (symlink/submodule not allowed)'); continue; }
  const buf = readFileSync(f);
  // Never skip a file: files with NUL bytes (binary, UTF-16) are scanned in every plausible decoding.
  const texts = buf.includes(0) ? [buf.toString('latin1'), buf.toString('utf16le'), buf.subarray(1).toString('utf16le')] : [buf.toString('utf8')];
  const lines = texts.join('\n').split('\n');
  lines.forEach((line, i) => {
    const at = f + ':' + (i + 1);
    for (const [name, re] of RULES) if (re.test(line)) problems.push(at + ' ' + name);
    for (const m of line.matchAll(EMAIL)) if (!EMAIL_OK.test(m[0])) problems.push(at + ' email address');
    const low = line.toLowerCase();
    for (const d of deny) if (low.includes(d)) problems.push(at + ' denylisted term');
  });
}
if (problems.length) {
  console.error('lint-personal: ' + problems.length + ' problem(s) (values not printed):');
  for (const p of problems) console.error('  ' + p);
  process.exit(1);
}
console.log('lint-personal: ok (' + deny.length + ' denylist terms)');
