// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// arch-lint-expect: no-restricted-imports=4, typescript/no-require-imports=3, import/no-dynamic-require=1, no-restricted-properties=3, no-eval=1, no-new-func=1, typescript/no-implied-eval=1
import { createRequire } from 'node:module';
import 'module';
import net = require('node:net');
void createRequire;
void net;
void require('node:vm');
declare const name: string;
void require(name);
void import('node:vm');
void process.getBuiltinModule('node:vm');
void process['getBuiltinModule']('node:net');
void process.binding('tcp_wrap');
void eval('1');
void new Function('return 1');
