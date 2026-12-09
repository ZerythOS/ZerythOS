// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import dgram from 'node:dgram';
import dns from 'node:dns';
import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import workerThreads from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { NetworkGuardError } from './support/network-guard.ts';

// The guard is installed by test/setup/setup.ts. Each block below is one gap in the first version.
// TEST-NET addresses (RFC 5737) are used so that, even if the guard failed, nothing real is reached.
const EXTERNAL = '203.0.113.7';
const noop = (): void => undefined;

/** Call obj[name](...args) without trusting the types of what Node exports. */
function callNamed(obj: object, name: string, args: unknown[]): unknown {
  const fn: unknown = Reflect.get(obj, name);
  if (typeof fn !== 'function') throw new Error(name + ' is not a function');
  return Reflect.apply(fn, obj, args) as unknown;
}

/** Run `open`; if it returns a socket (the guard did not fire) close it quietly, so the failure is clean. */
function attempt(open: () => net.Socket): void {
  const s = open();
  s.on('error', noop);
  s.destroy();
}

describe('guard gap a: a custom lookup option', () => {
  const lookup = (_h: string, _o: unknown, cb: (e: null, a: string, f: number) => void): void => {
    cb(null, EXTERNAL, 4);
  };

  it('throws for a name, even localhost, because the lookup can send it anywhere', () => {
    expect(() => {
      attempt(() => net.connect({ host: 'localhost', port: 9, lookup } as net.NetConnectOpts));
    }).toThrow(NetworkGuardError);
    expect(() => {
      attempt(() => net.connect({ port: 9, lookup } as net.NetConnectOpts));
    }).toThrow(NetworkGuardError);
  });

  it('is allowed together with a loopback IP literal', () => {
    expect(() => {
      attempt(() => net.connect({ host: '127.0.0.1', port: 9, lookup } as net.NetConnectOpts));
    }).not.toThrow();
  });
});

describe('guard gap b: every dns function, and Resolver instances', () => {
  const NAME = /^(lookup|resolve|reverse)/;

  it('every lookup*/resolve*/reverse* function of dns throws for a non-loopback argument', () => {
    const names = Object.keys(dns).filter((k) => NAME.test(k) && typeof Reflect.get(dns, k) === 'function');
    expect(names).toEqual(expect.arrayContaining(['lookup', 'lookupService', 'resolve', 'resolveTlsa', 'reverse']));
    for (const name of names) {
      expect(() => callNamed(dns, name, [EXTERNAL, 80, noop]), name).toThrow(NetworkGuardError);
    }
  });

  it('every one of them rejects in dns.promises', async () => {
    const names = Object.keys(dns.promises).filter((k) => NAME.test(k) && typeof Reflect.get(dns.promises, k) === 'function');
    expect(names).toContain('lookupService');
    for (const name of names) {
      await expect(Promise.resolve(callNamed(dns.promises, name, [EXTERNAL, 80])), name).rejects.toBeInstanceOf(NetworkGuardError);
    }
  });

  it('a Resolver instance cannot query an external name', () => {
    const r = new dns.Resolver();
    expect(() => {
      r.resolve4('example.com', noop);
    }).toThrow(NetworkGuardError);
    expect(() => {
      r.reverse(EXTERNAL, noop);
    }).toThrow(NetworkGuardError);
  });

  it('a promises Resolver instance rejects too', async () => {
    const r = new dns.promises.Resolver();
    await expect(r.resolve4('example.com')).rejects.toBeInstanceOf(NetworkGuardError);
    await expect(r.resolveTxt('example.com')).rejects.toBeInstanceOf(NetworkGuardError);
  });

  it('lookupService of an external address throws', () => {
    expect(() => {
      dns.lookupService(EXTERNAL, 80, noop);
    }).toThrow(NetworkGuardError);
  });
});

describe('guard gap c: unix sockets only under TMPDIR', () => {
  it('a socket outside TMPDIR throws', () => {
    expect(() => {
      attempt(() => net.connect('/var/run/docker.sock'));
    }).toThrow(NetworkGuardError);
    expect(() => {
      attempt(() => net.connect({ path: '/run/user/1000/bus' }));
    }).toThrow(NetworkGuardError);
  });

  it('the abstract namespace and a path that climbs out of TMPDIR throw', () => {
    expect(() => {
      attempt(() => net.connect({ path: '\0abstract' }));
    }).toThrow(NetworkGuardError);
    expect(() => {
      attempt(() => net.connect(join(tmpdir(), '..', '..', 'run', 'x.sock')));
    }).toThrow(NetworkGuardError);
  });

  it('a symlink inside TMPDIR that leads out throws', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zeryth-guard-'));
    symlinkSync('/etc', join(dir, 'out'));
    expect(() => {
      attempt(() => net.connect(join(dir, 'out', 'sock')));
    }).toThrow(NetworkGuardError);
  });

  it('a socket under TMPDIR still connects', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zeryth-guard-'));
    mkdirSync(join(dir, 'd'));
    const path = join(dir, 'd', 's.sock');
    const server = net.createServer((c) => {
      c.end('pong');
    });
    await new Promise<void>((r) => server.listen(path, r));
    const got = await new Promise<string>((resolve, reject) => {
      const c = net.connect(path);
      let data = '';
      c.on('data', (b) => (data += String(b)));
      c.on('end', () => {
        resolve(data);
      });
      c.on('error', reject);
    });
    expect(got).toBe('pong');
    await new Promise<void>((r) => server.close(() => {
      r();
    }));
  });
});

describe('guard gap d: UDP', () => {
  it('send to a non-loopback address throws, in every argument form', () => {
    const s = dgram.createSocket('udp4');
    s.on('error', noop);
    try {
      expect(() => {
        s.send('x', 9, EXTERNAL);
      }).toThrow(NetworkGuardError);
      expect(() => {
        s.send(Buffer.from('x'), 0, 1, 9, EXTERNAL, noop);
      }).toThrow(NetworkGuardError);
      expect(() => {
        s.send(Buffer.from('x'), 9, 'example.com');
      }).toThrow(NetworkGuardError);
    } finally {
      s.close();
    }
  });

  it('connect to a non-loopback address throws', () => {
    const s = dgram.createSocket('udp4');
    s.on('error', noop);
    try {
      expect(() => {
        s.connect(9, EXTERNAL);
      }).toThrow(NetworkGuardError);
    } finally {
      s.close();
    }
  });

  it('createSocket with a custom lookup throws', () => {
    expect(() => dgram.createSocket({ type: 'udp4', lookup: noop })).toThrow(NetworkGuardError);
  });

  it('loopback UDP still works', async () => {
    const server = dgram.createSocket('udp4');
    await new Promise<void>((r) => server.bind(0, '127.0.0.1', r));
    const port = server.address().port;
    const got = new Promise<string>((resolve) => server.once('message', (m) => {
      resolve(String(m));
    }));
    const client = dgram.createSocket('udp4');
    client.send('ping', port, '127.0.0.1');
    expect(await got).toBe('ping');
    client.close();
    server.close();
  });
});

describe('guard gap e: workers', () => {
  it('new Worker throws (a worker would run without the guard)', () => {
    expect(() => new Worker('process.exit(0)', { eval: true })).toThrow(NetworkGuardError);
    expect(() => new workerThreads.Worker('process.exit(0)', { eval: true })).toThrow(NetworkGuardError);
  });
});
