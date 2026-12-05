// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// The `zeryth` command line (P0): --version with the notices, --help, and `config check`. No module-level state, no
// process access: main.ts passes argv, the environment, output sinks and a file-existence probe, and gets an exit code.
// Nothing here opens a network connection (there is no src/net/ yet; I1).
import { type ConfigEnv, loadConfig } from '../config/index.ts';
import { type VersionInfo, printable, versionText } from './notices.ts';

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
}

export interface CliContext {
  readonly argv: readonly string[];
  readonly env: ConfigEnv;
  readonly io: CliIo;
  readonly version: VersionInfo;
  readonly isFile: (path: string) => boolean;
}

export const EXIT_OK = 0;
/** A runtime failure: an invalid config, a notice file missing from the install. */
export const EXIT_FAIL = 1;
/** Wrong usage: no command, an unknown command or option. */
export const EXIT_USAGE = 2;

export const USAGE = [
  'usage: zeryth <command>',
  '',
  '  -V, --version    print the version, the licence and the third-party notices',
  '  -h, --help       print this help',
  '  config check     load and validate the config file; print a JSON summary',
  '',
  'Pre-alpha (P0): the engine and the terminal UI are not built yet.',
  '',
].join('\n');

/** JSON with every character outside printable ASCII escaped, so the output is inert on any terminal. */
export function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[^\x20-\x7e]/g, (c) => '\\u' + (c.codePointAt(0) ?? 0).toString(16).padStart(4, '0'));
}

function version(ctx: CliContext): number {
  ctx.io.out(versionText(ctx.version));
  const p = ctx.version.paths;
  const missing = [p.license, p.trademarks, p.thirdParty].filter((f) => !ctx.isFile(f));
  for (const f of missing) ctx.io.err('zeryth: notice file missing from this installation: ' + printable(f) + '\n');
  return missing.length === 0 ? EXIT_OK : EXIT_FAIL;
}

function configCheck(ctx: CliContext): number {
  const r = loadConfig({ env: ctx.env });
  if (!r.ok) {
    ctx.io.out(asciiJson({ ok: false, command: 'config check', issues: r.issues }) + '\n');
    return EXIT_FAIL;
  }
  const providers = r.config.providers.map((p) => ({ id: p.id, kind: p.kind, baseURL: p.baseURL }));
  ctx.io.out(asciiJson({ ok: true, command: 'config check', version: ctx.version.version, source: r.source, root: r.root, providers }) + '\n');
  return EXIT_OK;
}

export function runCli(ctx: CliContext): number {
  const args = ctx.argv;
  const [first, second] = args;
  if (args.length === 1 && (first === '--version' || first === '-V')) return version(ctx);
  if (args.length === 1 && (first === '--help' || first === '-h')) {
    ctx.io.out(USAGE);
    return EXIT_OK;
  }
  if (args.length === 2 && first === 'config' && second === 'check') return configCheck(ctx);
  if (args.length === 0) ctx.io.err('zeryth: no command given\n\n' + USAGE);
  else ctx.io.err('zeryth: unknown command or option: ' + printable(args.join(' '), 200) + '\n\n' + USAGE);
  return EXIT_USAGE;
}
