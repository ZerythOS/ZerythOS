// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// `zeryth doctor`: what the permission model and the launcher actually did on this run, as one JSON document, read-only
// like `config check`. It is the one command that proves the drop on the file system as well as in has(): after the drop
// it makes a real write into each root and expects every one to be denied (a write that succeeds is removed and refuses).
// No text mode, no flags: the key set is pinned by test/cli/doctor.test.ts so a later change adds a field on purpose.
import { type DropEntry, type PermissionReport, type PostDropWrite, type SelfCheckContext, postDropWrites } from './selfcheck.ts';
import { ENV_STRIPPED_TABLE, type Marker, type StartupOk } from './startup.ts';
import type { ConfigIssue } from '../config/index.ts';
import { NODE_FLOOR } from './selfcheck.ts';

/**
 * What the permission model does not do, in one line. The README block, `doctor.limits[0]` and this constant are the same
 * string, byte for byte (test/security/L-1-permission.e2e.ts compares them). It names a scope only where a test makes a real
 * call that the launcher's flags deny.
 */
export const HONEST_LIMIT =
  "`--permission` blocks native addons, workers, WASI, the inspector and FFI, and blocks writes made through Node's fs API outside the config, data, runtime and workspace roots. It does not confine writes made through child processes (the shell tool) or `node:sqlite`; it does not stop the fs API following a symlink that sits inside a root and points outside it; it does not limit reads: zeryth can read any file your user can read; and it gives no egress control: `--allow-net` is all-or-nothing. Until the netns job (A-12, P1-11) exists there is no egress proof.";

export interface DoctorReport {
  readonly ok: true;
  readonly command: 'doctor';
  readonly version: string;
  readonly node: { readonly version: string; readonly floor: string };
  readonly permission: PermissionReport & {
    readonly drop: { readonly entries: readonly DropEntry[]; readonly notes: readonly string[]; readonly writes: readonly PostDropWrite[] };
  };
  readonly launcher: { readonly stripped: readonly string[]; readonly others: number };
  readonly paths: { readonly config: string; readonly data: string; readonly runtime: string; readonly workspace: string; readonly install: string };
  readonly markers: readonly Marker[];
  readonly limits: readonly string[];
}

export interface DoctorInput {
  readonly version: string;
  readonly nodeVersion: string;
  readonly started: StartupOk;
  readonly dropped: { readonly entries: readonly DropEntry[]; readonly notes: readonly string[] };
  readonly selfcheck: Pick<SelfCheckContext, 'probeFs' | 'pid' | 'clock'>;
}

export type DoctorResult = { readonly ok: true; readonly report: DoctorReport } | { readonly ok: false; readonly issues: readonly ConfigIssue[] };

const IN_TABLE: ReadonlySet<string> = new Set(ENV_STRIPPED_TABLE);

export function buildDoctor(input: DoctorInput): DoctorResult {
  const { started } = input;
  const writes = postDropWrites(started.roots, input.selfcheck);
  if (!writes.ok) return { ok: false, issues: writes.issues };
  const names = started.launch.names;
  const roots = started.roots;
  return {
    ok: true,
    report: {
      ok: true,
      command: 'doctor',
      version: input.version,
      node: { version: input.nodeVersion, floor: NODE_FLOOR },
      permission: { ...started.permission, drop: { entries: input.dropped.entries, notes: input.dropped.notes, writes: writes.writes } },
      launcher: {
        stripped: ENV_STRIPPED_TABLE.filter((n) => names.includes(n)),
        others: names.filter((n) => !IN_TABLE.has(n)).length + started.launch.uncounted,
      },
      paths: { config: roots.config, data: roots.data, runtime: roots.runtime, workspace: roots.workspace, install: roots.install },
      markers: started.markers,
      limits: [HONEST_LIMIT],
    },
  };
}
