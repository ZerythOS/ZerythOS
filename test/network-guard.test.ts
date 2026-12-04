// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import dns from 'node:dns';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NetworkGuardError, isLoopbackHost } from './support/network-guard.ts';

// The guard is installed by test/setup/setup.ts, not by this file: these tests prove the wiring.
// TEST-NET addresses (RFC 5737) are used so that, even if the guard failed, nothing real is reached.

describe('network guard: non-loopback is blocked', () => {
  it('net.connect to a non-loopback address throws', () => {
    expect(() => net.connect({ host: '203.0.113.7', port: 9 })).toThrow(NetworkGuardError);
    expect(() => net.connect(9, '198.51.100.1')).toThrow(/network guard/);
  });

  it('Socket#connect to a hostname throws without resolving it', () => {
    expect(() => new net.Socket().connect({ host: 'example.com', port: 443 })).toThrow(NetworkGuardError);
  });

  it('dns lookups of external names throw (callback and promise forms)', async () => {
    expect(() => {
      dns.lookup('example.com', () => undefined);
    }).toThrow(NetworkGuardError);
    await expect(dns.promises.lookup('example.com')).rejects.toBeInstanceOf(NetworkGuardError);
    await expect(dns.promises.resolve4('example.com')).rejects.toBeInstanceOf(NetworkGuardError);
  });

  it('fetch to a non-loopback URL rejects', async () => {
    await expect(fetch('https://example.com/')).rejects.toBeInstanceOf(NetworkGuardError);
    await expect(fetch(new Request('http://198.51.100.1/x'))).rejects.toBeInstanceOf(NetworkGuardError);
  });

  it('node:http requests to a non-loopback host throw', () => {
    expect(() => http.get('http://203.0.113.7/')).toThrow(NetworkGuardError);
  });
});

describe('network guard: loopback still works', () => {
  let server: http.Server;
  let port: number;

  beforeEach(async () => {
    server = http.createServer((_req, res) => {
      res.end('pong');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr: AddressInfo | string | null = server.address();
    if (typeof addr !== 'object' || addr === null) throw new Error('no address');
    port = addr.port;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => {
      resolve();
    }));
  });

  it('fetch, net.connect and dns.lookup of loopback succeed', async () => {
    const res = await fetch('http://127.0.0.1:' + String(port) + '/');
    expect(await res.text()).toBe('pong');

    await new Promise<void>((resolve, reject) => {
      const s = net.connect({ host: '127.0.0.1', port }, () => {
        s.destroy();
        resolve();
      });
      s.on('error', reject);
    });

    const looked = await dns.promises.lookup('localhost');
    expect(looked.address.length).toBeGreaterThan(0);
  });
});

describe('isLoopbackHost', () => {
  it.each(['localhost', 'LOCALHOST', '127.0.0.1', '127.9.9.9', '::1', '[::1]', '::ffff:127.0.0.1', 'localhost.'])(
    'accepts %s',
    (h) => {
      expect(isLoopbackHost(h)).toBe(true);
    },
  );
  it.each(['', 'example.com', '0.0.0.0', '10.0.0.1', '192.168.1.1', '203.0.113.7', '::', '::2', '128.0.0.1',
    '127.0.0.1.evil.test', 'localhost.evil.test', '::ffff:10.0.0.1'])('rejects %s', (h) => {
    expect(isLoopbackHost(h)).toBe(false);
  });
});
