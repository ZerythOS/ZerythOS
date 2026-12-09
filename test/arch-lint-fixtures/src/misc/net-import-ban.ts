// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// arch-lint-expect: no-restricted-imports=22
import 'node:net';
import 'node:http';
import 'node:https';
import 'node:http2';
import 'node:tls';
import 'node:dns';
import 'node:dns/promises';
import 'node:dgram';
import 'node:worker_threads';
import 'net';
import 'http';
import 'https';
import 'http2';
import 'tls';
import 'dns';
import 'dgram';
import 'worker_threads';
import 'undici';
import 'ws';
import 'node-fetch';
import 'axios';
import 'got';
