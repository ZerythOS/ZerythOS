// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Fails if a source/config file that takes comments lacks the SPDX header.
import { readFileSync } from 'node:fs';
import { repoFiles } from './files.mjs';

// bin/zeryth has no extension: the launcher is a shell script and carries the header like every other source file.
const NEEDS = /\.(mjs|js|cjs|ts|yml|yaml|sh|md)$|(^|\/)\.gitignore$|^bin\/[^/]+$/;
const ID = 'SPDX-License-Identifier: AGPL-3.0-or-later';

const bad = repoFiles().filter((f) => NEEDS.test(f) && !readFileSync(f, 'utf8').slice(0, 400).includes(ID));
if (bad.length) {
  console.error('check-spdx: missing "' + ID + '" in the first lines of:');
  for (const f of bad) console.error('  ' + f);
  process.exit(1);
}
console.log('check-spdx: ok');
