<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 The ZerythOS contributors -->

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/zerythos-wordmark-dark.svg">
    <img alt="ZerythOS" src="assets/brand/zerythos-wordmark-light.svg" width="420">
  </picture>
</p>

# ZerythOS™

Source code: <https://github.com/ZerythOS/ZerythOS>

Status: **pre-alpha skeleton**. This repository holds the licence, project policies, CI,
the config schema, the Bridge protocol schemas and a `zeryth` binary that only prints its
version and notices and checks the config. There is no engine and no release yet.

## What exists and what is planned

| Item | State |
|---|---|
| AGPL-3.0-or-later licence, SPDX headers | exists |
| Contribution rules (DCO sign-off) | exists |
| Security reporting policy, trademark policy, third-party notices | exists (trademark policy is a draft) |
| CI: SPDX and personal-identifier lint, architecture lint, unit tests, licence gate, secret scan, DCO check, dependency audit, build, built-binary boot test | exists |
| `zeryth` binary: `--version` (licence, trademark and third-party notices), `config check`, `doctor` | exists (a launcher script starts the bundle in `dist/` under Node's permission model; the bundle has no network code, and the boot test checks that a mock provider receives nothing from it; no egress test yet) |
| Launcher, permission self-check, `security` CI job | exists (see "Running zeryth" for what the permission model does and does not do) |
| Engine, model calls, terminal UI | planned, not built |
| Model provider adapters, MCP support | planned, not built |
| Sandboxed command execution | planned, not built |
| npm package | builds locally (`npm pack`); not published |
| Release artifacts | planned, not built |

Nothing in the "planned" rows can be installed or run today.

## Running zeryth

The installed `zeryth` is a launcher (`bin/zeryth`, a POSIX `sh` script), not the bundle. It starts the bundle under Node's
permission model: reads are allowed, writes are allowed in four directories only (the config root, the data root, the
runtime root and the working directory), and every `NODE_*`, `OPENSSL_*`, `SSL_CERT_*` and `PI_TUI_*` environment variable
is removed first (`zeryth doctor` says which, by name for the known ones and as a count for the rest). The bundle then
checks, with real writes, that the model is on, and drops the network, child processes and every write grant before a
read-only command (`config check`, `doctor`) reads anything.

- Run it from a directory of your own, not from `$HOME`, not from `/`, not from the temp directory itself, and not from
  inside the config or data root. The launcher refuses those, and says which kind of directory is the problem (never the
  value).
- A project-local install, where the package sits under the directory you run it from, is refused: zeryth is installed
  inside a directory it may write to; install it globally or run it from another directory.
- `zeryth --version`, `-V`, `--help` and `-h` (as the only argument) work from anywhere and get no write grant.
- Running `node dist/zeryth.mjs` directly (development) is accepted only when its flags are no wider than the launcher's;
  the self-check probes the temp directory, `$HOME` and the install directory with real writes, and refuses a run that can
  write there.

What the permission model does not do:

> `--permission` blocks native addons, workers, WASI, the inspector and FFI, and blocks writes made through Node's fs API outside the config, data, runtime and workspace roots. It does not confine writes made through child processes (the shell tool) or `node:sqlite`; it does not stop the fs API following a symlink that sits inside a root and points outside it; it does not limit reads: zeryth can read any file your user can read; and it gives no egress control: `--allow-net` is all-or-nothing. Until the netns job (A-12, P1-11) exists there is no egress proof.

Needs a Node 26 release build, 26.15.1 or newer. Every command except `--version`, `-V`, `--help` and `-h` checks the version Node reports at start and refuses an older one and any version with a prerelease suffix (such as `-rc.1` or `-pre`).

## Development

Needs a Node 26 release build, 26.15.1 or newer (26.x). A direct `node dist/zeryth.mjs` run goes through the same check, except for `--version` and `--help`.

```
npm ci --ignore-scripts
npm run check        # lint, unit tests, licence gate, build, package check, e2e boot test, security tests
npm run build        # dist/zeryth.mjs and dist/THIRD_PARTY_NOTICES
node dist/zeryth.mjs --version
```

See [CONTRIBUTING.md](CONTRIBUTING.md) (sign-off required), [SECURITY.md](SECURITY.md)
and [TRADEMARKS.md](TRADEMARKS.md).

## Licence

Copyright (C) 2026 The ZerythOS contributors. Licensed under the GNU Affero General
Public License, version 3 or (at your option) any later version. See [LICENSE](LICENSE).
This program comes with ABSOLUTELY NO WARRANTY; see the licence for details.

The ZerythOS name and logo are trademarks of the ZerythOS project and are not covered
by the AGPL. The logo files in `assets/brand/` are not open source. See
[TRADEMARKS.md](TRADEMARKS.md).
