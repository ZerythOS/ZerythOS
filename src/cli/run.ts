// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// The `zeryth` command line: --version with the notices, --help, `config check` and `doctor`. No module-level state, no
// process access: main.ts passes argv, the environment, output sinks, the permission API and a file-existence probe, and
// gets an exit code. Nothing here opens a network connection (there is no src/net/ yet; I1).
//
// Startup: --version, --help and the usage error print fixed text and touch nothing. Every other command is run only
// through runCommand(), which needs the StartupOk of the environment, self-check and root checks (startup.ts) and then
// drops the scopes the command does not need (selfcheck.ts) before the command reads anything, so a command added to
// COMMANDS cannot skip either step.
import { type ConfigEnv, type ConfigFs, type ConfigIssue, loadConfig } from '../config/index.ts';
import { buildDoctor } from './doctor.ts';
import { type VersionInfo, printable, versionText } from './notices.ts';
import { type DropEntry, type DropScope, type SelfCheckContext, dropFor } from './selfcheck.ts';
import { type Marker, type RootFs, StartupOk, nodeRootFs } from './startup.ts';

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
  /** Names (never values) of the variables in the process environment. */
  readonly presentNames: readonly string[];
  /** The umask before zeryth set its own (`inherited`) and the one in force now (`current`). */
  readonly umask: { readonly inherited: number; readonly current: number };
  /** The current user id, to check who owns the roots. */
  readonly uid: number;
  /** File access for the root checks and for the config file. Default: node:fs. Tests inject spies. */
  readonly rootFs?: RootFs;
  readonly configFs?: ConfigFs;
  /** The permission API, the node arguments, the probe file system and the rest the self-check needs. Required: no command runs without it. */
  readonly selfcheck: SelfCheckContext;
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
  '  doctor           print what the permission model and the launcher did on this run (JSON)',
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

/** 0o77 -> "0077". */
function maskText(mask: number): string {
  return '0' + (mask & 0o777).toString(8).padStart(3, '0');
}

/** What a command's drop step did, for the commands that report it. */
export interface Dropped {
  readonly entries: readonly DropEntry[];
  readonly notes: readonly string[];
}

const CA_FILE_MARKER: Marker = { id: 'ca-file', level: 'red', message: 'net.caFile is set: that CA file is trusted in addition to the bundled roots (path not shown)' };

function configCheck(ctx: CliContext, started: StartupOk): number {
  const r = loadConfig(ctx.configFs === undefined ? { env: ctx.env, root: started.configRoot } : { env: ctx.env, root: started.configRoot, fs: ctx.configFs });
  if (!r.ok) {
    ctx.io.out(asciiJson({ ok: false, command: 'config check', issues: r.issues }) + '\n');
    return EXIT_FAIL;
  }
  const providers = r.config.providers.map((p) => ({ id: p.id, kind: p.kind, baseURL: p.baseURL }));
  const markers = r.config.net.caFile === undefined ? started.markers : [...started.markers, CA_FILE_MARKER];
  ctx.io.out(
    asciiJson({
      ok: true,
      command: 'config check',
      version: ctx.version.version,
      source: r.source,
      root: r.root,
      dataRoot: started.dataRoot,
      runtimeRoot: started.runtimeRoot,
      runtimeSource: started.runtimeSource,
      umask: maskText(ctx.umask.current),
      umaskInherited: maskText(ctx.umask.inherited),
      permission: started.permission.state,
      launcher: started.permission.launcher,
      mode: started.permission.mode,
      markers,
      providers,
    }) + '\n',
  );
  return EXIT_OK;
}

function doctor(ctx: CliContext, started: StartupOk, dropped: Dropped): number {
  const r = buildDoctor({ version: ctx.version.version, nodeVersion: ctx.selfcheck.nodeVersion, started, dropped, selfcheck: ctx.selfcheck });
  if (!r.ok) {
    ctx.io.out(asciiJson({ ok: false, command: 'doctor', issues: r.issues }) + '\n');
    return EXIT_FAIL;
  }
  ctx.io.out(asciiJson(r.report) + '\n');
  return EXIT_OK;
}

/** A command that needs the startup checks. Its handler can only be reached through runCommand(). */
export interface Command {
  /** The whole argv, e.g. ['config', 'check']. */
  readonly words: readonly string[];
  /** The scopes the command gives up before it reads or parses anything. Required: a command that needs all three says so with []. */
  readonly drop: readonly DropScope[];
  readonly run: (ctx: CliContext, started: StartupOk, dropped: Dropped) => number;
  /** How a refusal is reported for this command. */
  readonly refuse: (ctx: CliContext, issues: readonly ConfigIssue[]) => number;
}

/** The default refusal report: one stderr line per issue. */
export function refuseOnStderr(ctx: CliContext, issues: readonly ConfigIssue[]): number {
  for (const i of issues) ctx.io.err('zeryth: refusing to start: ' + printable(i.code, 64) + ': ' + printable(i.message, 300) + '\n');
  return EXIT_FAIL;
}

function refuseAsJson(command: string): Command['refuse'] {
  return (ctx, issues) => {
    ctx.io.out(asciiJson({ ok: false, command, issues }) + '\n');
    return EXIT_FAIL;
  };
}

/** Read-only commands give up the network, child processes and every write grant before they parse a file (C-L.5). */
const READ_ONLY: readonly DropScope[] = ['net', 'child', 'fs.write'];

export const COMMANDS: readonly Command[] = [
  { words: ['config', 'check'], drop: READ_ONLY, run: configCheck, refuse: refuseAsJson('config check') },
  { words: ['doctor'], drop: READ_ONLY, run: doctor, refuse: refuseAsJson('doctor') },
];

/** The one-argument shapes that print fixed text and touch nothing. bin/zeryth lists the same four; a test compares them. */
export const EXEMPT_VERSION: readonly string[] = ['--version', '-V'];
export const EXEMPT_HELP: readonly string[] = ['--help', '-h'];

function isOneOf(value: string | undefined, list: readonly string[]): boolean {
  return value !== undefined && list.includes(value);
}

function sameWords(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((w, i) => w === b[i]);
}

/** Startup, then the drop, then the command: the one way a handler is called. */
function runCommand(ctx: CliContext, command: Command): number {
  const started = StartupOk.check({ env: ctx.env, presentNames: ctx.presentNames, fs: ctx.rootFs ?? nodeRootFs, uid: ctx.uid, selfcheck: ctx.selfcheck });
  if (!started.ok) return command.refuse(ctx, started.issues);
  const permission = ctx.selfcheck.permission;
  if (permission === undefined) return command.refuse(ctx, [{ path: 'permission', code: 'permission-off', message: "Node's permission model is not on: start zeryth through the launcher" }]);
  const dropped = dropFor(command.drop, permission, started.value.roots, started.value.permission.mode);
  if (!dropped.ok) return command.refuse(ctx, dropped.issues);
  return command.run(ctx, started.value, dropped);
}

export function runCli(ctx: CliContext): number {
  const args = ctx.argv;
  const [first] = args;
  // The exempt shapes (Q2): exactly one argument, one of these four. They print fixed text and read no root.
  if (args.length === 1 && isOneOf(first, EXEMPT_VERSION)) return version(ctx);
  if (args.length === 1 && isOneOf(first, EXEMPT_HELP)) {
    ctx.io.out(USAGE);
    return EXIT_OK;
  }
  const command = COMMANDS.find((c) => sameWords(c.words, args));
  if (command !== undefined) return runCommand(ctx, command);
  if (args.length === 0) ctx.io.err('zeryth: no command given\n\n' + USAGE);
  else ctx.io.err('zeryth: unknown command or option: ' + printable(args.join(' '), 200) + '\n\n' + USAGE);
  return EXIT_USAGE;
}
