// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// The mock provider as its own process, for the built-binary e2e (atlas-redesign 8.6, Test layers, "E2E, built
// binary": the mock runs as a separate process). Started with `node test/support/mock-provider-process.ts` (Node runs
// the TypeScript directly). Every request it receives is captured; with no reply scripted, each one gets the harness's
// fixed 500 and is counted as unexpected, so at P0 any request at all is a finding.
//
// Protocol, one JSON object per line:
//   stdout, first line:   {"ready":true,"url":"http://127.0.0.1:<port>","pid":<pid>}
//   stdin "report":        stdout {"report":{requests, unexpected, errors, seen: [{method, path, bytes}]}}
//   stdin closed, SIGTERM: the mock closes, prints a final {"report":...} line and the process exits 0.
// Anything else on stdin is answered with {"error":"unknown command"}.
import { createInterface } from 'node:readline';
import { type MockProvider, startMockProvider } from './mock-provider.ts';

function report(mock: MockProvider): string {
  return JSON.stringify({
    report: {
      requests: mock.requests.length,
      unexpected: mock.unexpected,
      errors: mock.errors,
      seen: mock.requests.map((r) => ({ method: r.method, path: r.path, bytes: r.raw.length })),
    },
  });
}

const mock = await startMockProvider();
let closing = false;

async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  await mock.close();
  process.stdout.write(report(mock) + '\n');
}

process.on('SIGTERM', () => {
  void shutdown();
});

const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  if (line.trim() === 'report') process.stdout.write(report(mock) + '\n');
  else process.stdout.write(JSON.stringify({ error: 'unknown command' }) + '\n');
});
lines.on('close', () => {
  void shutdown();
});

process.stdout.write(JSON.stringify({ ready: true, url: mock.url, pid: process.pid }) + '\n');
