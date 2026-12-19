// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Stands in for dist/zeryth.mjs in a stub installation (test/support/launcher-harness.ts): it reports what the launcher
// gave it, or, when ZTEST_PROGRAM names a file, runs that file with the same flags and environment. It is copied as
// dist/zeryth.mjs, so it is written without a single type annotation: it must run as plain JavaScript.
import { pathToFileURL } from 'node:url';

const program = process.env['ZTEST_PROGRAM'];
if (program !== undefined && program !== '') {
  await import(pathToFileURL(program).href);
} else {
  // process.umask() with no argument is deprecated (it writes the mask twice); the pair below reads it and sets it back.
  const mask = process.umask(0o077);
  process.umask(mask);
  process.stdout.write(
    JSON.stringify({
      cwd: process.cwd(),
      pid: process.pid,
      argv: process.argv.slice(2),
      execArgv: process.execArgv,
      envNames: Object.keys(process.env).sort(),
      stripped: process.env['ZERYTH_LAUNCH_STRIPPED'],
      umask: '0' + mask.toString(8).padStart(3, '0'),
    }) + '\n',
  );
}
