// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Entry point of the `zeryth` binary: the bundle's only entry (scripts/build.mjs). Wires the process to runCli().
//
// ZERYTH_BUILD_INLINED is replaced by the build (esbuild "define") with the JSON list of inlined third-party packages.
// Running from source it is not defined: `typeof` is then "undefined" and the notices say so.
import { statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type InlinedPackage, type NoticePaths, parseInlinedList } from './notices.ts';
import { EXIT_FAIL, runCli } from './run.ts';
import type { SelfCheckContext } from './selfcheck.ts';
import { nodePhysicalFs, nodeProbeFs } from './startup.ts';
import { VERSION } from '../version.ts';

declare const ZERYTH_BUILD_INLINED: string | undefined;

function buildInlined(): readonly InlinedPackage[] | undefined | 'invalid' {
  return parseInlinedList(typeof ZERYTH_BUILD_INLINED === 'string' ? ZERYTH_BUILD_INLINED : undefined);
}

function noticePaths(bundled: boolean): NoticePaths {
  const here = dirname(fileURLToPath(import.meta.url));
  // Bundled: <package>/dist/zeryth.mjs, with the generated dist/THIRD_PARTY_NOTICES next to it.
  // From source: <repo>/src/cli/main.ts.
  const root = bundled ? resolve(here, '..') : resolve(here, '..', '..');
  return {
    license: join(root, 'LICENSE'),
    trademarks: join(root, 'TRADEMARKS.md'),
    thirdParty: bundled ? join(here, 'THIRD_PARTY_NOTICES') : join(root, 'THIRD_PARTY_NOTICES'),
  };
}

/** The package directory: the one that holds dist/. Bundled: the parent of the directory this file is in. From source: the repository. */
function installDir(bundled: boolean): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return bundled ? resolve(here, '..') : resolve(here, '..', '..');
}

/** The cwd, or an empty string when the working directory is gone: the self-check refuses an empty one. */
function currentDir(): string {
  try {
    return process.cwd();
  } catch {
    return '';
  }
}

function selfcheckContext(bundled: boolean): SelfCheckContext {
  return {
    permission: process.permission,
    execArgv: process.execArgv,
    probeFs: nodeProbeFs,
    pathFs: nodePhysicalFs,
    cwd: currentDir(),
    install: installDir(bundled),
    nodeVersion: process.versions.node,
    launchStripped: process.env['ZERYTH_LAUNCH_STRIPPED'],
    pid: process.pid,
    clock: () => process.hrtime.bigint(),
  };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function main(): void {
  // First statement, before anything reads or creates a file: every file made from here on is private to the user.
  // The call returns the mask it replaces; the second call returns the one now in force, and both are reported.
  const umaskInherited = process.umask(0o077);
  const umask = process.umask(0o077);
  // A closed pipe (zeryth --version | head -1) is not a crash.
  process.stdout.on('error', () => {
    process.exitCode = EXIT_FAIL;
  });
  const inlined = buildInlined();
  if (inlined === 'invalid') {
    process.stderr.write('zeryth: this build carries an invalid notice list (rebuild it)\n');
    process.exitCode = EXIT_FAIL;
    return;
  }
  process.exitCode = runCli({
    argv: process.argv.slice(2),
    env: {
      HOME: process.env['HOME'],
      XDG_CONFIG_HOME: process.env['XDG_CONFIG_HOME'],
      XDG_DATA_HOME: process.env['XDG_DATA_HOME'],
      XDG_RUNTIME_DIR: process.env['XDG_RUNTIME_DIR'],
    },
    presentNames: Object.keys(process.env),
    umask: { inherited: umaskInherited, current: umask },
    uid: process.getuid?.() ?? -1,
    io: {
      out: (text) => process.stdout.write(text),
      err: (text) => process.stderr.write(text),
    },
    version: { version: VERSION, paths: noticePaths(inlined !== undefined), inlined },
    isFile,
    selfcheck: selfcheckContext(inlined !== undefined),
  });
}

main();
