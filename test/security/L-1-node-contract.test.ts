// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// L-1, the Node facts the launcher and the self-check rely on, as executable pins. Each case starts the running Node
// (process.execPath) with real permission flags and records what a real call does. A Node release that changes one of
// these facts fails here first, before any launcher test is read for what it means.
// There is no skip and no todo in this file on purpose: it must run in full on every Node version the project pins.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

const Out = z.record(z.string(), z.unknown());
const PRE = "const fs=require('fs');const out={};const t=(k,f)=>{try{f();out[k]='allowed'}catch(e){out[k]=e.code??String(e)}};";
const POST = ';process.stdout.write(JSON.stringify(out));';
const QUIET = ['--disable-warning=ExperimentalWarning', '--disable-warning=PERM0001', '--disable-warning=PERM0002', '--disable-warning=PERM0005', '--disable-warning=PERM0006'];

interface Result {
  readonly out: Record<string, unknown>;
  readonly stderr: string;
  readonly status: number | null;
}

let base = '';

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'zeryth-contract-')));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

let counter = 0;
/** A fresh directory under the work base. */
function dir(label: string): string {
  counter += 1;
  const d = join(base, String(counter) + '-' + label);
  mkdirSync(d, { recursive: true });
  return d;
}

/** Run `body` (it fills `out` and may use `t`) under `node --permission --allow-fs-read=* <flags>`. */
function node(flags: readonly string[], body: string, opts: { env?: Record<string, string>; cwd?: string; permission?: boolean; manualOutput?: boolean } = {}): Result {
  const args = [...(opts.permission === false ? [] : ['--permission', '--allow-fs-read=*']), ...flags, '-e', PRE + body + (opts.manualOutput === true ? '' : POST)];
  const r = spawnSync(process.execPath, args, { env: { PATH: process.env['PATH'] ?? '', ...opts.env }, cwd: opts.cwd ?? base, encoding: 'utf8', timeout: 30_000 });
  if (r.error !== undefined) throw r.error;
  return { out: r.stdout === '' ? {} : Out.parse(JSON.parse(r.stdout)), stderr: r.stderr, status: r.status };
}

const DENIED = 'ERR_ACCESS_DENIED';

describe('N2: a grant on an existing directory', () => {
  it('covers the directory, what is made below it and files in it; a sibling and the parent are denied', () => {
    const g = dir('n2');
    mkdirSync(join(g, 'root'));
    mkdirSync(join(g, 'other'));
    const r = node(
      ['--allow-fs-write=' + join(g, 'root')],
      `const g=${JSON.stringify(g)};
      t('file',()=>fs.writeFileSync(g+'/root/a','x'));
      t('mkdirp',()=>fs.mkdirSync(g+'/root/sub/deep',{recursive:true}));
      t('deep',()=>fs.writeFileSync(g+'/root/sub/deep/b','x'));
      t('sibling',()=>fs.writeFileSync(g+'/other/c','x'));
      t('parent',()=>fs.writeFileSync(g+'/d','x'))`,
    );
    expect(r.out).toEqual({ file: 'allowed', mkdirp: 'allowed', deep: 'allowed', sibling: DENIED, parent: DENIED });
  });
});

describe('N3: a grant on a path that does not exist yet', () => {
  it('the bare path covers only that exact path: the directory can be made, nothing in it can be written', () => {
    const g = dir('n3');
    const r = node(
      ['--allow-fs-write=' + join(g, 'new')],
      `const g=${JSON.stringify(g)};
      t('mkdir',()=>fs.mkdirSync(g+'/new'));
      t('file',()=>fs.writeFileSync(g+'/new/a','x'));
      t('sub',()=>fs.mkdirSync(g+'/new/sub'));
      t('subfile',()=>fs.writeFileSync(g+'/new/sub/b','x'));
      t('sibling',()=>fs.writeFileSync(g+'/other','x'))`,
    );
    expect(r.out).toEqual({ mkdir: 'allowed', file: DENIED, sub: DENIED, subfile: DENIED, sibling: DENIED });
  });

  it('N3b: <path>/* covers the path itself and everything below it, and not a sibling with the same prefix', () => {
    const g = dir('n3b');
    const r = node(
      ['--allow-fs-write=' + join(g, 'new') + '/*'],
      `const g=${JSON.stringify(g)};
      t('mkdir',()=>fs.mkdirSync(g+'/new'));
      t('file',()=>fs.writeFileSync(g+'/new/a','x'));
      t('sub',()=>fs.mkdirSync(g+'/new/sub'));
      t('subfile',()=>fs.writeFileSync(g+'/new/sub/b','x'));
      t('prefix',()=>fs.writeFileSync(g+'/newer','x'))`,
    );
    expect(r.out).toEqual({ mkdir: 'allowed', file: 'allowed', sub: 'allowed', subfile: 'allowed', prefix: DENIED });
  });

  it('a root whose parent is also missing: mkdir of the root alone fails (ENOENT), parents are denied; a recursive mkdir of the root is allowed and creates the missing parents', () => {
    const g = dir('n3-parent');
    const r = node(
      ['--allow-fs-write=' + join(g, 'a', 'b', 'root') + '/*'],
      `const g=${JSON.stringify(g)};
      t('mkdirRoot',()=>fs.mkdirSync(g+'/a/b/root'));
      t('mkdirParent',()=>fs.mkdirSync(g+'/a'));
      t('mkdirpRoot',()=>fs.mkdirSync(g+'/a/b/root',{recursive:true}));
      t('fileInRoot',()=>fs.writeFileSync(g+'/a/b/root/f','x'));
      t('fileInParent',()=>fs.writeFileSync(g+'/a/b/f','x'))`,
    );
    expect(r.out).toEqual({ mkdirRoot: 'ENOENT', mkdirParent: DENIED, mkdirpRoot: 'allowed', fileInRoot: 'allowed', fileInParent: DENIED });
    expect(readdirSync(join(g, 'a', 'b'))).toEqual(['root']);
  });
});

describe('N3c, N3d, N3e: the wildcard form, lexical grants and symlinks', () => {
  it('has() under <root>/*: the root and what is below it are true; the parent, <root>-evil and a .. escape are not', () => {
    const g = dir('n3c');
    mkdirSync(join(g, 'exists'));
    mkdirSync(join(g, 'outside'));
    const r = node(
      ['--allow-fs-write=' + join(g, 'exists') + '/*', '--allow-fs-write=' + join(g, 'missing') + '/*'],
      `const g=${JSON.stringify(g)};
      for (const [k,p] of [['root','/exists'],['below','/exists/x'],['missingRoot','/missing'],['missingBelow','/missing/x'],['parent',''],['outside','/outside'],['evil','/exists-evil'],['evilBelow','/exists-evil/x'],['er','/existser']]) out['has '+k]=process.permission.has('fs.write',g+p);
      t('write',()=>fs.writeFileSync(g+'/exists/a','x'));
      t('dotdot',()=>fs.writeFileSync(g+'/exists/../outside/b','x'));
      t('mkdirMissing',()=>fs.mkdirSync(g+'/missing'));
      t('fileMissing',()=>fs.writeFileSync(g+'/missing/d','x'))`,
    );
    expect(r.out).toEqual({
      'has root': true,
      'has below': true,
      'has missingRoot': true,
      'has missingBelow': true,
      'has parent': false,
      'has outside': false,
      'has evil': false,
      'has evilBelow': false,
      'has er': false,
      write: 'allowed',
      dotdot: DENIED,
      mkdirMissing: 'allowed',
      fileMissing: 'allowed',
    });
  });

  it('a symlink inside a granted root that points outside lets a write through (a stated limit), for the wildcard and the exact grant alike', () => {
    for (const form of ['wildcard', 'exact']) {
      const g = dir('n3e-' + form);
      mkdirSync(join(g, 'root'));
      mkdirSync(join(g, 'outside'));
      symlinkSync(join(g, 'outside'), join(g, 'root', 'link'));
      const grant = '--allow-fs-write=' + join(g, 'root') + (form === 'wildcard' ? '/*' : '');
      const r = node([grant], `const g=${JSON.stringify(g)};t('viaLink',()=>fs.writeFileSync(g+'/root/link/c','x'));t('direct',()=>fs.writeFileSync(g+'/outside/d','x'))`);
      expect(r.out, form).toEqual({ viaLink: 'allowed', direct: DENIED });
      expect(readdirSync(join(g, 'outside')), form).toEqual(['c']);
    }
  });

  it('grants are lexical: a grant given as a symlink covers writes through the symlink path only, and the real path the other way round', () => {
    const g = dir('n3d');
    mkdirSync(join(g, 'real'));
    symlinkSync(join(g, 'real'), join(g, 'lnk'));
    const viaLink = node(
      ['--allow-fs-write=' + join(g, 'lnk')],
      `const g=${JSON.stringify(g)};t('link',()=>fs.writeFileSync(g+'/lnk/a','x'));t('real',()=>fs.writeFileSync(g+'/real/b','x'))`,
    );
    expect(viaLink.out).toEqual({ link: 'allowed', real: DENIED });
    const viaReal = node(
      ['--allow-fs-write=' + join(g, 'real')],
      `const g=${JSON.stringify(g)};t('link',()=>fs.writeFileSync(g+'/lnk/c','x'));t('real',()=>fs.writeFileSync(g+'/real/d','x'))`,
    );
    expect(viaReal.out).toEqual({ link: DENIED, real: 'allowed' });
  });

  it('has(fs.write) without a path is false under granted roots (the reason a drop read-back must name a path)', () => {
    const g = dir('pathless');
    mkdirSync(join(g, 'r1'));
    const r = node(
      ['--allow-fs-write=' + join(g, 'r1') + '/*', '--allow-fs-write=' + join(g, 'r2') + '/*'],
      `const g=${JSON.stringify(g)};
      out.pathless=process.permission.has('fs.write');
      out.r1=process.permission.has('fs.write',g+'/r1/x');
      out.r2=process.permission.has('fs.write',g+'/r2/x')`,
    );
    expect(r.out).toEqual({ pathless: false, r1: true, r2: true });
  });
});

describe('N4: * and , in a grant path', () => {
  it('a * in a grant is a wildcard over the prefix', () => {
    const g = dir('n4-star');
    mkdirSync(join(g, 'star_ok'));
    const r = node(['--allow-fs-write=' + g + '/st*'], `const g=${JSON.stringify(g)};t('other',()=>fs.writeFileSync(g+'/star_other','x'));t('unrelated',()=>fs.writeFileSync(g+'/zz','x'))`);
    expect(r.out).toEqual({ other: 'allowed', unrelated: DENIED });
  });

  it('a , is a literal path character, in five shapes; each prints the same uncoded warning, which stays visible', () => {
    const WARN = 'Passing a comma-separated list of paths is no longer valid';
    // grant: the flag value for directory d; made: directories the test creates first; allowed: the ones that must take a write.
    const shapes: ReadonlyArray<{ grant: (d: string) => string; made: (d: string) => string[]; allowed: (d: string) => string[] }> = [
      // --allow-fs-write=/d/a,/d/b: only the literal path "/d/a,/d/b" (a directory "a," holding the path of b), not a, not b
      { grant: (d) => d + '/a,' + d + '/b', made: (d) => [d + '/a', d + '/b', d + '/zz', d + '/a,' + d + '/b'], allowed: (d) => [d + '/a,' + d + '/b'] },
      // --allow-fs-write=/d/a,b and /d/a,b/*: the literal directory "a,b"
      { grant: (d) => d + '/a,b', made: (d) => [d + '/a', d + '/b', d + '/a,b'], allowed: (d) => [d + '/a,b'] },
      { grant: (d) => d + '/a,b/*', made: (d) => [d + '/a', d + '/b', d + '/a,b'], allowed: (d) => [d + '/a,b'] },
      // --allow-fs-write=/d/a,: the literal "a,"
      { grant: (d) => d + '/a,', made: (d) => [d + '/a', d + '/b', d + '/a,'], allowed: (d) => [d + '/a,'] },
      // --allow-fs-write=/d/a,*: a wildcard over the literal prefix "a,": none of a, b or zz
      { grant: (d) => d + '/a,*', made: (d) => [d + '/a', d + '/b', d + '/zz'], allowed: () => [] },
    ];
    for (const s of shapes) {
      const d = dir('n4-shape');
      const made = s.made(d);
      for (const m of made) mkdirSync(m, { recursive: true });
      const r = node(['--allow-fs-write=' + s.grant(d)], `for (const p of ${JSON.stringify(made)}) t(p,()=>fs.writeFileSync(p+'/x','x'))`);
      const allowed = new Set(s.allowed(d));
      const expected: Record<string, string> = {};
      for (const m of made) expected[m] = allowed.has(m) ? 'allowed' : DENIED;
      expect(r.out, s.grant('<d>')).toEqual(expected);
      expect(r.stderr, s.grant('<d>')).toContain(WARN);
    }
  });
});

describe('N5, N6: NODE_OPTIONS and audit mode', () => {
  it('N5: NODE_OPTIONS=--permission-audit makes has() false while a real write succeeds, and the flag is not in execArgv', () => {
    const g = dir('n5');
    const r = node(
      ['--allow-fs-write=' + g],
      `out.has=process.permission.has('fs.write',${JSON.stringify(join(base, 'n5-escape'))});
      t('write',()=>fs.writeFileSync(${JSON.stringify(join(base, 'n5-escape'))},'x'));
      out.execArgvHasAudit=process.execArgv.includes('--permission-audit');
      out.env=process.env.NODE_OPTIONS`,
      { env: { NODE_OPTIONS: '--permission-audit' } },
    );
    expect(r.out).toEqual({ has: false, write: 'allowed', execArgvHasAudit: false, env: '--permission-audit' });
    rmSync(join(base, 'n5-escape'), { force: true });
  });

  it('N5 control and N5c: enforcing, the same write is denied; --permission-audit as an argument is in execArgv', () => {
    const r = node([], `t('write',()=>fs.writeFileSync(${JSON.stringify(join(base, 'n5c-escape'))},'x'))`);
    expect(r.out).toEqual({ write: DENIED });
    const a = node(['--permission-audit'], `out.execArgvHasAudit=process.execArgv.includes('--permission-audit')`);
    expect(a.out).toEqual({ execArgvHasAudit: true });
    rmSync(join(base, 'n5c-escape'), { force: true });
  });

  it('N5d, N5e: audit mode is global: a Worker starts and a native load reaches the loader; under enforcement both are denied', () => {
    const body = `
      try { const w = new (require('worker_threads').Worker)('1',{eval:true}); w.on('error',()=>{}); out.worker='started'; w.terminate() } catch (e) { out.worker=e.code }
      try { process.dlopen({exports:{}},'/nonexistent/x.node') } catch (e) { out.dlopen=e.code }`;
    const audit = node([], body, { env: { NODE_OPTIONS: '--permission-audit' } });
    expect(audit.out).toEqual({ worker: 'started', dlopen: 'ERR_DLOPEN_FAILED' });
    const enforcing = node([], body);
    expect(enforcing.out).toEqual({ worker: DENIED, dlopen: 'ERR_DLOPEN_DISABLED' });
  });

  it('N6: NODE_OPTIONS can widen the grant: --allow-fs-write=* and the four allow flags take effect', () => {
    const wide = node([], `out.has=process.permission.has('fs.write','/anywhere/x');t('write',()=>fs.writeFileSync(${JSON.stringify(join(base, 'n6-wide'))},'x'))`, {
      env: { NODE_OPTIONS: '--allow-fs-write=*' },
    });
    expect(wide.out).toEqual({ has: true, write: 'allowed' });
    expect(wide.stderr).toBe('');
    rmSync(join(base, 'n6-wide'), { force: true });
    const flags = node([], `for (const s of ['addon','child','worker','wasi']) out[s]=process.permission.has(s)`, {
      env: { NODE_OPTIONS: '--allow-addons --allow-child-process --allow-worker --allow-wasi' },
    });
    expect(flags.out).toEqual({ addon: true, child: true, worker: true, wasi: true });
    for (const code of ['PERM0001', 'PERM0002', 'PERM0005', 'PERM0006']) expect(flags.stderr).toContain(code);
  });

  it('N16: env -u NODE_OPTIONS removes it before node starts, so the audit flag has no effect', () => {
    const r = spawnSync(
      '/usr/bin/env',
      ['-u', 'NODE_OPTIONS', process.execPath, '--permission', '--allow-fs-read=*', '-e', `try{require('fs').writeFileSync(${JSON.stringify(join(base, 'n16'))},'x');console.log('allowed')}catch(e){console.log(e.code)};console.log(String(process.env.NODE_OPTIONS))`],
      { env: { PATH: process.env['PATH'] ?? '', NODE_OPTIONS: '--permission-audit' }, encoding: 'utf8' },
    );
    expect(r.stdout).toBe(DENIED + '\nundefined\n');
    rmSync(join(base, 'n16'), { force: true });
  });
});

describe('N7: scope names', () => {
  it('has() with a name that is not a scope is false and never throws', () => {
    const r = node([], `for (const s of ['bogus','fs.nope','']) { try { out[s]=process.permission.has(s) } catch (e) { out[s]='throws '+e.code } }`);
    expect(r.out).toEqual({ bogus: false, 'fs.nope': false, '': false });
  });

  it('N7b: every scope the self-check reads is false by default and true once its flag is given', () => {
    const names = ['addon', 'worker', 'wasi', 'inspector', 'ffi', 'openssl.store'];
    const read = `for (const s of ${JSON.stringify(names)}) out[s]=process.permission.has(s)`;
    expect(node([], read).out).toEqual(Object.fromEntries(names.map((n) => [n, false])));
    const all = ['--allow-addons', '--allow-worker', '--allow-wasi', '--allow-inspector', '--allow-ffi', '--allow-openssl-store'];
    expect(node([...QUIET, ...all], read).out).toEqual(Object.fromEntries(names.map((n) => [n, true])));
    for (const [flag, name] of [['--allow-child-process', 'child'], ['--allow-net', 'net']] as const) {
      expect(node([...QUIET], `out.v=process.permission.has(${JSON.stringify(name)})`).out, name).toEqual({ v: false });
      expect(node([...QUIET, flag], `out.v=process.permission.has(${JSON.stringify(name)})`).out, name + ' granted').toEqual({ v: true });
    }
  });

  it('N7c: --allow-fs-vfs is a flag but no scope name this version knows reads true; if one ever does, the question of how to check it reopens', () => {
    const candidates = ['fs.vfs', 'vfs', 'fs-vfs', 'fs.vfs.read', 'fs.vfs.write', 'fs.vfs.mount', 'vfs.mount'];
    const read = `for (const s of ${JSON.stringify(candidates)}) out[s]=process.permission.has(s)`;
    const r = node([...QUIET, '--allow-fs-vfs'], read);
    expect(r.out).toEqual(Object.fromEntries(candidates.map((n) => [n, false])));
    expect(r.status).toBe(0);
  });
});

describe('N8: permission.drop', () => {
  const FLAGS = ['--allow-child-process', '--allow-net', ...QUIET];

  it('N8, N8d: after dropping net, child and fs.write: writes, mkdir, overwrite, spawn, listen, connect, dns and udp are denied', () => {
    const g = dir('n8');
    const r = node(
      ['--allow-fs-write=' + g, ...FLAGS],
      `const g=${JSON.stringify(g)};const cp=require('child_process'),net=require('net'),dgram=require('dgram'),dns=require('dns');
      // The outcome of an async API: its error code, or what it did instead, within three seconds.
      // A denied listen throws from a later tick, so an uncaught exception counts as the outcome while one is pending.
      let pending=null;process.on('uncaughtException',e=>{if(pending===null)throw e;pending(e.code)});
      const outcome=(em,start,ok)=>new Promise(res=>{const timer=setTimeout(()=>res('no event'),3000);
        const end=v=>{clearTimeout(timer);pending=null;res(v)};pending=end;em.on('error',e=>end(e.code));em.on(ok,()=>end('SUCCEEDED'));
        try{start()}catch(e){end(e.code)}});
      (async()=>{
        out.before={child:process.permission.has('child'),net:process.permission.has('net')};
        t('writeBefore',()=>fs.writeFileSync(g+'/a','x'));
        t('spawnBefore',()=>cp.spawnSync('true'));
        const server=net.createServer(c=>c.end());
        await new Promise(r=>server.listen(0,'127.0.0.1',r));
        const port=server.address().port;
        for (const s of ['net','child','fs.write']) process.permission.drop(s);
        out.after={child:process.permission.has('child'),net:process.permission.has('net'),write:process.permission.has('fs.write',g+'/b')};
        t('write',()=>fs.writeFileSync(g+'/b','x'));
        t('overwrite',()=>fs.writeFileSync(g+'/a','y'));
        t('mkdir',()=>fs.mkdirSync(g+'/d'));
        t('spawn',()=>cp.spawnSync('true'));
        const l=net.createServer();
        out.listen=await outcome(l,()=>l.listen(0,'127.0.0.1'),'listening');
        const u=dgram.createSocket('udp4');
        out.udp=await outcome(u,()=>u.bind(0,'127.0.0.1'),'listening');
        out.dns=await new Promise(res=>{try{dns.lookup('localhost',e=>res(e?e.code:'SUCCEEDED'))}catch(e){res(e.code)}});
        const c=net.connect(port,'127.0.0.1');
        out.connect=await outcome(c,()=>{},'connect');
        process.stdout.write(JSON.stringify(out));process.exit(0);
      })()`,
      { manualOutput: true },
    );
    expect(r.stderr).toBe('');
    expect(r.out).toEqual({
      before: { child: true, net: true },
      after: { child: false, net: false, write: false },
      writeBefore: 'allowed',
      spawnBefore: 'allowed',
      write: DENIED,
      overwrite: DENIED,
      mkdir: DENIED,
      spawn: DENIED,
      listen: DENIED,
      udp: DENIED,
      dns: DENIED,
      connect: DENIED,
    });
  });

  it('N8b: drop(fs.write, <path>) removes that path only', () => {
    const g = dir('n8b');
    mkdirSync(join(g, 'one'));
    mkdirSync(join(g, 'two'));
    const r = node(
      ['--allow-fs-write=' + join(g, 'one'), '--allow-fs-write=' + join(g, 'two')],
      `const g=${JSON.stringify(g)};process.permission.drop('fs.write',g+'/one');
      t('one',()=>fs.writeFileSync(g+'/one/z','x'));t('two',()=>fs.writeFileSync(g+'/two/z','x'));
      out.hasOne=process.permission.has('fs.write',g+'/one/z');out.hasTwo=process.permission.has('fs.write',g+'/two/z')`,
    );
    expect(r.out).toEqual({ one: DENIED, two: 'allowed', hasOne: false, hasTwo: true });
  });

  it('under wildcard grants the per-root read-back is true before the drop and false after it, and write and mkdir are denied', () => {
    const g = dir('n8-wild');
    mkdirSync(join(g, 'r1'));
    const r = node(
      ['--allow-fs-write=' + join(g, 'r1') + '/*', '--allow-fs-write=' + join(g, 'r2') + '/*'],
      `const g=${JSON.stringify(g)};
      out.before={pathless:process.permission.has('fs.write'),r1:process.permission.has('fs.write',g+'/r1/x'),r2:process.permission.has('fs.write',g+'/r2/x')};
      process.permission.drop('fs.write');
      out.after={pathless:process.permission.has('fs.write'),r1:process.permission.has('fs.write',g+'/r1/x'),r2:process.permission.has('fs.write',g+'/r2/x')};
      t('write',()=>fs.writeFileSync(g+'/r1/a','x'));t('mkdir',()=>fs.mkdirSync(g+'/r2'))`,
    );
    expect(r.out).toEqual({
      before: { pathless: false, r1: true, r2: true },
      after: { pathless: false, r1: false, r2: false },
      write: DENIED,
      mkdir: DENIED,
    });
  });
});

describe('N9: has(fs.write, path) with the shape of the real roots', () => {
  it('the four roots and files below are true; the config parent, HOME, the temp dir and the workspace parent are false', () => {
    const g = dir('n9');
    const home = join(g, 'home');
    const roots = [join(home, '.config', 'zeryth'), join(home, '.local', 'share', 'zeryth'), join(home, '.local', 'share', 'zeryth', 'run'), join(g, 'ws')];
    for (const r of roots) mkdirSync(r, { recursive: true });
    const probes = [...roots, ...roots.map((r) => r + '/file'), join(home, '.config'), home, g, join(g, 'tmp'), join(home, '.local', 'share')];
    const r = node(
      roots.map((x) => '--allow-fs-write=' + x + '/*'),
      `for (const p of ${JSON.stringify(probes)}) out[p]=process.permission.has('fs.write',p)`,
    );
    const expected: Record<string, boolean> = {};
    for (const p of probes) expected[p] = roots.some((root) => p === root || p.startsWith(root + '/'));
    expect(r.out).toEqual(expected);
    expect(Object.values(expected).filter(Boolean)).toHaveLength(8);
  });
});

describe('N10: warnings', () => {
  it('the two flags print their warnings; the two named suppressions hide them and a planted SecurityWarning stays visible', () => {
    const child = node(['--allow-child-process'], `require('child_process').spawnSync('true')`);
    expect(child.stderr).toContain('PERM0002');
    const net = node(['--allow-net'], '');
    expect(net.stderr).toContain('ExperimentalWarning');
    const quiet = node(
      ['--allow-child-process', '--allow-net', '--disable-warning=ExperimentalWarning', '--disable-warning=PERM0002'],
      `require('child_process').spawnSync('true');process.emitWarning('planted-a','SecurityWarning');process.emitWarning('planted-b','SecurityWarning','SEC0001')`,
    );
    expect(quiet.stderr).not.toContain('PERM0002');
    expect(quiet.stderr).not.toContain('ExperimentalWarning');
    expect(quiet.stderr).toContain('SecurityWarning: planted-a');
    expect(quiet.stderr).toContain('planted-b');
  });
});

describe('N11: os.tmpdir()', () => {
  it('is TMPDIR, then TMP, then TEMP, else /tmp; a trailing slash is stripped and an empty TMPDIR counts as unset', () => {
    const ask = (env: Record<string, string>): string => {
      const r = spawnSync(process.execPath, ['-p', "require('os').tmpdir()"], { env: { PATH: process.env['PATH'] ?? '', ...env }, encoding: 'utf8' });
      return r.stdout.trim();
    };
    expect(ask({ TMPDIR: '/tmp/x' })).toBe('/tmp/x');
    expect(ask({ TMPDIR: '/tmp/x/' })).toBe('/tmp/x');
    expect(ask({ TMPDIR: '' })).toBe('/tmp');
    expect(ask({})).toBe('/tmp');
    expect(ask({ TMPDIR: '/' })).toBe('/');
    expect(ask({ TMP: '/tmp/y' })).toBe('/tmp/y');
    expect(ask({ TEMP: '/tmp/z' })).toBe('/tmp/z');
    expect(ask({ TMPDIR: '/tmp/a', TMP: '/tmp/b', TEMP: '/tmp/c' })).toBe('/tmp/a');
    expect(ask({ TMP: '/tmp/b', TEMP: '/tmp/c' })).toBe('/tmp/b');
  });
});

describe('N17: a node.config.json in the working directory', () => {
  it('is not loaded without --experimental-default-config-file or --experimental-config-file', () => {
    for (const [label, text] of [
      ['grant', { permission: { 'allow-fs-write': ['*'], 'allow-child-process': true } }],
      ['audit', { nodeOptions: { 'permission-audit': true } }],
    ] as const) {
      const cwd = dir('n17-' + label);
      writeFileSync(join(cwd, 'node.config.json'), JSON.stringify(text));
      const target = join(base, 'n17-' + label + '-escape');
      const r = node([], `out.has=process.permission.has('fs.write','/anywhere/x');out.child=process.permission.has('child');t('write',()=>fs.writeFileSync(${JSON.stringify(target)},'x'))`, { cwd });
      expect(r.out, label).toEqual({ has: false, child: false, write: DENIED });
      rmSync(target, { force: true });
    }
  });
});

describe('the Node release', () => {
  it('is 26.15.1 or newer in major 26 (the floor the launcher and the self-check state)', () => {
    const [major = 0, minor = 0, patch = 0] = process.versions.node.split('.').map(Number);
    expect(major).toBe(26);
    expect(minor > 15 || (minor === 15 && patch >= 1)).toBe(true);
  });
});
