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
| `zeryth` binary: `--version` (licence, trademark and third-party notices), `config check` | exists (bundled with esbuild into `dist/`; it has no network code, and the boot test checks that a mock provider receives nothing from it and that both commands give the same output under Node's permission model with network and child processes denied; no egress test yet) |
| Engine, model calls, terminal UI | planned, not built |
| Model provider adapters, MCP support | planned, not built |
| Sandboxed command execution | planned, not built |
| npm package | builds locally (`npm pack`); not published |
| Release artifacts | planned, not built |

Nothing in the "planned" rows can be installed or run today.

## Development

Needs Node 26 or newer.

```
npm ci --ignore-scripts
npm run check        # lint, unit tests, licence gate, build, package check, e2e boot test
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
