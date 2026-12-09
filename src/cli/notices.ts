// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// The licence, trademark and third-party notices that `zeryth --version` prints (atlas-redesign 8.2, P0 exit gate:
// "zeryth --version shows the notices"). Pure: the caller passes the paths and the build's list of inlined packages.
import { z } from 'zod';

/** One third-party package inlined into the bundle. The build writes this list (scripts/build.mjs). */
export const InlinedPackageSchema = z.strictObject({
  name: z.string().min(1).max(214),
  version: z.string().min(1).max(64),
  license: z.string().min(1).max(256),
  copyright: z.string().min(1).max(512),
});
export type InlinedPackage = z.output<typeof InlinedPackageSchema>;
export const InlinedPackagesSchema = z.array(InlinedPackageSchema).max(500);

/**
 * The build's notice list as compiled into the bundle: undefined when there is none (running from source), the parsed
 * list, or 'invalid' when it is not JSON or fails the schema. 'invalid' must stop the binary: printing the notices
 * without the inlined packages would drop their licence notices silently.
 */
export function parseInlinedList(raw: string | undefined): readonly InlinedPackage[] | undefined | 'invalid' {
  if (raw === undefined) return undefined;
  try {
    const r = InlinedPackagesSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : 'invalid';
  } catch {
    return 'invalid';
  }
}

/** Code whose notice ships in THIRD_PARTY_NOTICES before the code itself does. None today. */
export interface ReservedNotice {
  readonly component: string;
  readonly license: string;
  readonly copyright: string;
  readonly status: string;
}

export const RESERVED_NOTICES: readonly ReservedNotice[] = [];

export interface NoticePaths {
  readonly license: string;
  readonly trademarks: string;
  readonly thirdParty: string;
}

export interface VersionInfo {
  readonly version: string;
  readonly paths: NoticePaths;
  /** undefined when running from source (nothing is inlined then). */
  readonly inlined: readonly InlinedPackage[] | undefined;
}

/**
 * Text safe to print on a terminal: every character outside printable ASCII becomes \u{hex}, so a path or a package
 * field cannot carry control sequences, bidi overrides or zero-width characters to the screen.
 */
export function printable(text: string, max = 1024): string {
  let out = '';
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    out += c >= 0x20 && c <= 0x7e ? ch : '\\u{' + c.toString(16) + '}';
    if (out.length >= max) return out.slice(0, max) + '...';
  }
  return out;
}

/** Where the source of this version lives (AGPL-3.0 section 13): the release tag in the project repository. */
export function sourceUrl(version: string): string {
  return 'https://github.com/ZerythOS/ZerythOS/tree/v' + printable(version);
}

export function versionText(info: VersionInfo): string {
  const lines = [
    'zeryth ' + printable(info.version),
    'Copyright (C) 2026 The ZerythOS contributors.',
    'License: GNU Affero General Public License, version 3 or (at your option) any later version',
    '(AGPL-3.0-or-later). This program comes with ABSOLUTELY NO WARRANTY; see the licence.',
    'Source code: ' + sourceUrl(info.version),
    'This is free software: you may redistribute and/or modify it under the terms of the GNU Affero General Public License, version 3 or later.',
    '  Licence text: ' + printable(info.paths.license),
    '',
    'Trademarks: "ZerythOS" is an unregistered trademark of the ZerythOS project. The licence',
    'grants no rights to the name; forks must pick a different name.',
    '  Policy: ' + printable(info.paths.trademarks),
    '',
    'Third-party notices: ' + printable(info.paths.thirdParty),
  ];
  for (const r of RESERVED_NOTICES) {
    lines.push('  ' + r.component + ' (' + r.license + ') ' + r.copyright + ' [' + r.status + ']');
  }
  if (info.inlined === undefined) {
    lines.push('  (running from source: no dependencies are inlined)');
  } else {
    for (const p of info.inlined) {
      lines.push('  ' + printable(p.name) + ' ' + printable(p.version) + ' (' + printable(p.license) + ') ' + printable(p.copyright) + ' [inlined]');
    }
  }
  return lines.join('\n') + '\n';
}
