<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 The ZerythOS contributors -->
# Contributing to ZerythOS

ZerythOS is licensed under AGPL-3.0-or-later. Contributions are accepted under the
same licence. There is no CLA; we use the Developer Certificate of Origin (DCO).

## Developer Certificate of Origin

Every commit must carry a `Signed-off-by:` line. It states that you wrote the change
or have the right to submit it under the project licence, as set out in the DCO 1.1:
<https://developercertificate.org/>

Add it with `git commit -s`, which appends:

    Signed-off-by: Your Name <you@example.com>

The name and email must match the commit author. A CI check (`dco`) fails any
non-merge commit in a pull request that lacks the line. To fix a missed sign-off:
`git rebase --signoff <base>` and force-push your own branch.

## Pull requests

- Open a PR against `main`. Direct pushes to `main` are not accepted.
- All required checks must pass: `lint`, `unit`, `licence-gate`, `secrets`, `dco`, `deps-audit`.
- Run the same checks locally with `npm run check` (Node 22.19 or newer, no install step needed).
- Tests and source must be hermetic: no absolute home paths, no personal names or
  emails, no real API keys, no network. The `lint` job enforces this.
- Every source and config file that takes comments starts with the SPDX header:
  `SPDX-License-Identifier: AGPL-3.0-or-later`.

## Security issues

Do not open a public issue. See [SECURITY.md](SECURITY.md).

## Trademark

The name and logo are not covered by the code licence. See [TRADEMARKS.md](TRADEMARKS.md).
