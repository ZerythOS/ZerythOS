// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Network guard for tests (atlas-redesign 8.6: "unit and integration tests use a guard that throws on
// any non-loopback connect"). Patches net.Socket#connect (which http, https, tls and undici all go
// through), every lookup*/resolve*/reverse* function of dns and dns.promises and of both Resolver
// prototypes, dgram send/connect, worker_threads.Worker and global fetch.
// Allowed: loopback (127.0.0.0/8, ::1, localhost); unix sockets under TMPDIR only; a custom `lookup`
// option only together with a loopback IP literal.
// Not covered: child processes (unit and integration jobs run in a netns before P1) and a
// `new dgram.Socket()` built directly with a custom lookup (dgram.createSocket is covered).
import dgram from 'node:dgram';
import dns from 'node:dns';
import { realpathSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import workerThreads from 'node:worker_threads';

export class NetworkGuardError extends Error {
  readonly code = 'ERR_NETWORK_GUARD';
  constructor(what: string) {
    super('network guard: blocked non-loopback access (' + what + ')');
    this.name = 'NetworkGuardError';
  }
}

/** True for localhost, 127.0.0.0/8, ::1 and ::ffff:127.0.0.0/8. Never resolves names. */
export function isLoopbackHost(host: string): boolean {
  let h = host.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);
  if (h === 'localhost') return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
  if (mapped?.[1] !== undefined) h = mapped[1];
  const family = net.isIP(h);
  if (family === 4) return h.startsWith('127.');
  if (family === 6) return h === '::1' || /^(0{1,4}:){7}0{0,3}1$/.test(h);
  return false;
}

function assertLoopback(host: string, what: string): void {
  if (!isLoopbackHost(host)) throw new NetworkGuardError(what + ' ' + host);
}

/** A loopback IP literal ("127.0.0.1", "::1", "[::1]"), as opposed to a name that has to be resolved. */
function isLoopbackLiteral(host: string): boolean {
  const h = host.trim();
  return net.isIP(h.startsWith('[') && h.endsWith(']') ? h.slice(1, -1) : h) !== 0 && isLoopbackHost(h);
}

/** realpath that also works for a path that does not exist yet (its directory is resolved instead). */
function realish(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    try {
      return join(realpathSync(dirname(path)), basename(path));
    } catch {
      return path;
    }
  }
}

/** True for a unix socket path inside TMPDIR (symlinks resolved, so a link cannot lead out). */
function underTmpdir(path: string): boolean {
  if (path === '' || path.includes('\0')) return false; // includes the abstract namespace
  return realish(resolve(path)).startsWith(realish(tmpdir()) + sep);
}

/** What a Socket#connect argument list points at. */
type Target = { readonly path: string } | { readonly host: string; readonly customLookup: boolean };

function connectTarget(args: readonly unknown[]): Target {
  let first: unknown = args[0];
  // net.connect() hands Socket#connect a normalised [options, callback] array.
  if (Array.isArray(first)) first = first[0] as unknown;
  if (typeof first === 'object' && first !== null) {
    const o = first as { path?: unknown; host?: unknown; lookup?: unknown };
    if (typeof o.path === 'string') return { path: o.path };
    return {
      host: typeof o.host === 'string' && o.host !== '' ? o.host : 'localhost',
      customLookup: typeof o.lookup === 'function',
    };
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return { path: first };
  return { host: typeof args[1] === 'string' ? args[1] : 'localhost', customLookup: false };
}

/** Every name-resolving function: matched by prefix, so one added in a later Node is covered too. */
const DNS_NAME = /^(lookup|resolve|reverse)/;

/** Own function properties of `obj` whose name resolves something. */
function dnsFunctions(obj: object): string[] {
  return Object.getOwnPropertyNames(obj).filter((k) => DNS_NAME.test(k) && typeof Reflect.get(obj, k) === 'function');
}

/** Promise-returning APIs report the guard as a rejection, not a synchronous throw. */
function rejecting(fn: () => unknown): unknown {
  try {
    return fn();
  } catch (e) {
    return Promise.reject(e instanceof Error ? e : new Error(String(e)));
  }
}

type Call = (self: unknown, args: unknown[]) => unknown;

/** Replace obj[key] with a wrapper that receives the original as a plain call function. */
function patch(obj: object, key: string, wrap: (call: Call, self: unknown, args: unknown[]) => unknown): () => void {
  const original: unknown = Reflect.get(obj, key);
  if (typeof original !== 'function') throw new Error('network guard: ' + key + ' is not a function');
  const call: Call = (self, args) => Reflect.apply(original, self, args) as unknown;
  const wrapper = function guarded(this: unknown, ...args: unknown[]): unknown {
    return wrap(call, this, args);
  };
  Object.defineProperty(obj, key, { value: wrapper, configurable: true, writable: true, enumerable: true });
  return () => {
    Object.defineProperty(obj, key, { value: original, configurable: true, writable: true, enumerable: true });
  };
}

/** Install the guard. Returns a function that puts everything back. */
export function installNetworkGuard(): () => void {
  const restore: Array<() => void> = [];

  restore.push(
    patch(net.Socket.prototype, 'connect', (call, self, args) => {
      const t = connectTarget(args);
      if ('path' in t) {
        if (!underTmpdir(t.path)) throw new NetworkGuardError('unix socket ' + t.path + ' outside TMPDIR');
      } else {
        assertLoopback(t.host, 'connect');
        // A custom lookup can resolve any name to any address, so only an IP literal is safe with one.
        if (t.customLookup && !isLoopbackLiteral(t.host)) throw new NetworkGuardError('custom lookup for ' + t.host);
      }
      return call(self, args);
    }),
  );

  // dns and dns.promises, and the Resolver classes (an instance bypasses the module functions).
  const dnsTargets: ReadonlyArray<readonly [object, string, boolean]> = [
    [dns, 'dns', false],
    [dns.Resolver.prototype, 'dns.Resolver', false],
    [dns.promises, 'dns.promises', true],
    [dns.promises.Resolver.prototype, 'dns.promises.Resolver', true],
  ];
  for (const [obj, label, promised] of dnsTargets) {
    for (const name of dnsFunctions(obj)) {
      restore.push(
        patch(obj, name, (call, self, args) => {
          const check = (): unknown => {
            const host = args[0];
            if (typeof host === 'string') assertLoopback(host, label + '.' + name);
            else if (name !== 'lookup') throw new NetworkGuardError(label + '.' + name);
            return call(self, args);
          };
          return promised ? rejecting(check) : check();
        }),
      );
    }
  }

  // dgram: send, sendto, connect and connectSync take the address as a string after the first argument
  // (numbers are the port, offset and length). No address means loopback, so only strings are checked.
  for (const name of ['send', 'sendto', 'connect', 'connectSync']) {
    if (typeof Reflect.get(dgram.Socket.prototype, name) !== 'function') continue;
    restore.push(
      patch(dgram.Socket.prototype, name, (call, self, args) => {
        for (const a of args.slice(1)) {
          if (typeof a === 'string' && !/^\d+$/.test(a)) assertLoopback(a, 'dgram.' + name);
        }
        return call(self, args);
      }),
    );
  }
  restore.push(
    patch(dgram, 'createSocket', (call, self, args) => {
      const o = args[0];
      if (typeof o === 'object' && o !== null && typeof (o as { lookup?: unknown }).lookup === 'function') {
        throw new NetworkGuardError('dgram.createSocket with a custom lookup');
      }
      return call(self, args);
    }),
  );

  restore.push(
    patch(workerThreads, 'Worker', () => {
      throw new NetworkGuardError('new Worker (a worker would run without the guard)');
    }),
  );
  syncBuiltinESMExports(); // so `import { Worker } from 'node:worker_threads'` sees the patch

  restore.push(
    patch(globalThis, 'fetch', (call, self, args) =>
      rejecting(() => {
        const input = args[0];
        const href = input instanceof Request ? input.url : String(input);
        let host: string | undefined;
        try {
          host = new URL(href).hostname;
        } catch {
          host = undefined; // relative or malformed: let fetch reject it the usual way
        }
        if (host !== undefined) assertLoopback(host, 'fetch');
        return call(self, args);
      }),
    ),
  );

  return () => {
    for (const r of restore.reverse()) r();
    syncBuiltinESMExports();
  };
}
