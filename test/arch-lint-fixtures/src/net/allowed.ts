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
import '_http_agent';
import 'node:_http_agent';
import '_http_client';
import 'node:_http_client';
import '_http_common';
import 'node:_http_common';
import '_http_incoming';
import 'node:_http_incoming';
import '_http_outgoing';
import 'node:_http_outgoing';
import '_http_server';
import 'node:_http_server';
import '_tls_common';
import 'node:_tls_common';
import '_tls_wrap';
import 'node:_tls_wrap';
import 'inspector';
import 'node:inspector';
import 'inspector/promises';
import 'node:inspector/promises';
import 'cluster';
import 'node:cluster';
void fetch('https://example.invalid/');
void globalThis.fetch;
void new WebSocket('wss://example.invalid/');
