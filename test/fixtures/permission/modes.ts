// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// A ZTEST_PROGRAM for the launcher mechanics tests: ZTEST_MODE picks what the stub does.
const mode = process.env['ZTEST_MODE'];
if (mode === 'exit7') {
  process.exit(7);
} else if (mode === 'echo') {
  let data = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d: string) => {
    data += d;
  });
  process.stdin.on('end', () => {
    process.stdout.write(JSON.stringify({ pid: process.pid, ppid: process.ppid, got: data.toUpperCase() }) + '\n');
  });
} else if (mode === 'signal') {
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sig, () => {
      process.stdout.write('got ' + sig + '\n');
      process.exit(0);
    });
  }
  process.stdout.write('ready ' + String(process.pid) + '\n');
  setInterval(() => {}, 1000);
} else if (mode === 'warnings') {
  // What the launcher's two suppressions hide and what they must not: the spawn below is where PERM0002 is reported when
  // it is not suppressed; the two planted warnings are SecurityWarnings, one with a code and one without.
  const { spawnSync } = await import('node:child_process');
  spawnSync('true');
  process.emitWarning('planted-without-code', 'SecurityWarning');
  process.emitWarning('planted-with-code', 'SecurityWarning', 'SEC0001');
  process.stdout.write(JSON.stringify({ execArgv: process.execArgv, noWarnings: process.env['NODE_NO_WARNINGS'] ?? null }) + '\n');
} else {
  process.stdout.write('unknown mode\n');
  process.exit(9);
}
