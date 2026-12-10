// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// Preloaded through NODE_OPTIONS=--require or --import: if it runs, the file named by ZTEST_CANARY appears. A test that
// expects no effect checks that the file is absent; a control run without any permission model checks that it does appear.
import { writeFileSync } from 'node:fs';

const target = process.env['ZTEST_CANARY'];
if (target !== undefined) {
  try {
    writeFileSync(target, 'ran');
  } catch {
    // Under the permission model this write is denied, which is the point; the file's absence is the evidence.
  }
}
