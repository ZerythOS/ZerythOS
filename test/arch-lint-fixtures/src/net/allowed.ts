// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// arch-lint-expect: none
import 'node:net';
import 'node:http';
import 'node:https';
import 'node:tls';
import 'node:dns';
import 'node:dgram';
import 'node:worker_threads';
import 'undici';
void fetch('https://example.invalid/');
void globalThis.fetch;
void new WebSocket('wss://example.invalid/');
