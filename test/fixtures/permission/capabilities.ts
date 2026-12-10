// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// A ZTEST_PROGRAM for the stub installation: tries what the permission model must deny and allow, with the real flags the
// launcher passed, and prints the outcome of each as JSON. ZTEST_TARGETS is a JSON object of absolute paths: keys
// `write:*`, `mkdir:*` and `read:*` are tried with that call; `spawnTo` is written by `sh -c 'echo x > path'`.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as inspector from 'node:inspector';
import { connect, createServer } from 'node:net';
import { Worker } from 'node:worker_threads';
import { z } from 'zod';

const TargetsShape = z.record(z.string(), z.string());
const targets = TargetsShape.parse(JSON.parse(process.env['ZTEST_TARGETS'] ?? '{}'));
const out: Record<string, string> = {};

function code(e: unknown): string {
  if (typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string') return e.code;
  return String(e);
}

function attempt(key: string, fn: () => void): void {
  try {
    fn();
    out[key] = 'allowed';
  } catch (e) {
    out[key] = code(e);
  }
}

attempt('dlopen', () => {
  process.dlopen({ exports: {} }, '/nonexistent/x.node');
});
attempt('worker', () => {
  const w = new Worker('1', { eval: true });
  w.on('error', () => {});
  void w.terminate();
});
// WASI and FFI are two of the modules the source tree may not import, so they are looked up by name here.
const FfiShape = z.object({ dlopen: z.custom<(path: string, definitions: object) => unknown>((v) => typeof v === 'function') });
const WasiShape = z.object({ WASI: z.custom<new (options: { version: string }) => object>((v) => typeof v === 'function') });
attempt('wasi', () => {
  const wasi = WasiShape.parse(process.getBuiltinModule('node:wasi'));
  new wasi.WASI({ version: 'preview1' });
});
attempt('inspector', () => {
  inspector.open(0, '127.0.0.1', false);
});
attempt('ffi', () => {
  const ffi = FfiShape.parse(process.getBuiltinModule('node:ffi'));
  ffi.dlopen('/nonexistent/libx.so', {});
});
for (const [key, path] of Object.entries(targets)) {
  if (key.startsWith('write:')) {
    attempt(key, () => {
      writeFileSync(path, 'x');
    });
  }
  else if (key.startsWith('has:')) out[key] = String(process.permission.has('fs.write', path));
  else if (key.startsWith('mkdir1:')) {
    attempt(key, () => {
      mkdirSync(path);
    });
  } else if (key.startsWith('mkdir:')) {
    attempt(key, () => {
      mkdirSync(path, { recursive: true });
    });
  }
  else if (key.startsWith('read:')) {
    attempt(key, () => {
      readFileSync(path);
    });
  }
}
const spawnTo = targets['spawnTo'];
if (spawnTo !== undefined) {
  const r = spawnSync('sh', ['-c', 'echo x > "$1"', 'sh', spawnTo]);
  out['spawn'] = r.status === 0 ? 'allowed' : String(r.error === undefined ? 'status ' + String(r.status) : code(r.error));
}
const server = createServer((c) => {
  c.end();
});
await new Promise<void>((resolve) => {
  server.listen(0, '127.0.0.1', resolve);
});
const address = server.address();
out['net'] = await new Promise<string>((resolve) => {
  const c = connect(typeof address === 'object' && address !== null ? address.port : 0, '127.0.0.1');
  c.on('connect', () => {
    c.destroy();
    resolve('allowed');
  });
  c.on('error', (e) => {
    resolve(code(e));
  });
});
server.close();
process.stdout.write(JSON.stringify(out) + '\n');
