<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 The ZerythOS contributors -->
# ZerythOS™

Status: **pre-alpha skeleton**. This repository currently holds the licence, project
policies and CI. There is no application code and no release yet.

## What exists and what is planned

| Item | State |
|---|---|
| AGPL-3.0-or-later licence, SPDX headers | exists |
| Contribution rules (DCO sign-off) | exists |
| Security reporting policy, trademark policy, third-party notices | exists (trademark policy is a draft) |
| CI: SPDX and personal-identifier lint, unit tests of the CI scripts, licence gate, secret scan, DCO check, dependency audit | exists |
| Engine, command-line tool (`zeryth`), terminal UI | planned, not built |
| Model provider adapters, MCP support | planned, not built |
| Sandboxed command execution | planned, not built |
| Release artifacts, npm package | planned, not built |

Nothing in the "planned" rows can be installed or run today.

## Development

Needs Node 22.19 or newer. There is nothing to install yet.

```
npm run check
```

See [CONTRIBUTING.md](CONTRIBUTING.md) (sign-off required), [SECURITY.md](SECURITY.md)
and [TRADEMARKS.md](TRADEMARKS.md).

## Licence

Copyright (C) 2026 The ZerythOS contributors. Licensed under the GNU Affero General
Public License, version 3 or (at your option) any later version. See [LICENSE](LICENSE).
This program comes with ABSOLUTELY NO WARRANTY; see the licence for details.
