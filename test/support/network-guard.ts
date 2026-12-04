// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Network guard for tests (atlas-redesign 8.6: "unit and integration tests use a guard that throws on
// any non-loopback connect"). Patches net.Socket#connect (which http, https, tls and undici all go
// through), the dns functions and global fetch. Loopback (127.0.0.0/8, ::1, localhost) and unix
// sockets stay allowed. Not covered: UDP (dgram) and child processes.
import dns from 'node:dns';
import net from 'node:net';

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

/** Host that a Socket#connect argument list points at, or undefined for a unix socket. */
function connectHost(args: readonly unknown[]): string | undefined {
  let first: unknown = args[0];
  // net.connect() hands Socket#connect a normalised [options, callback] array.
  if (Array.isArray(first)) first = first[0] as unknown;
  if (typeof first === 'object' && first !== null) {
    const o = first as { path?: unknown; host?: unknown };
    if (typeof o.path === 'string') return undefined;
    return typeof o.host === 'string' && o.host !== '' ? o.host : 'localhost';
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return undefined; // unix socket path
  return typeof args[1] === 'string' ? args[1] : 'localhost';
}

const DNS_FUNCTIONS = [
  'lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname',
  'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTxt',
  'reverse',
] as const;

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
      const host = connectHost(args);
      if (host !== undefined) assertLoopback(host, 'connect');
      return call(self, args);
    }),
  );

  for (const name of DNS_FUNCTIONS) {
    restore.push(
      patch(dns, name, (call, self, args) => {
        if (typeof args[0] === 'string') assertLoopback(args[0], 'dns.' + name);
        else if (name !== 'lookup') throw new NetworkGuardError('dns.' + name);
        return call(self, args);
      }),
      patch(dns.promises, name, (call, self, args) =>
        rejecting(() => {
          if (typeof args[0] !== 'string') throw new NetworkGuardError('dns.promises.' + name);
          assertLoopback(args[0], 'dns.promises.' + name);
          return call(self, args);
        }),
      ),
    );
  }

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
  };
}
