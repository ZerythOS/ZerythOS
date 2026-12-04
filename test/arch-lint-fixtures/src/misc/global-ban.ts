// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
// ARCH-LINT FIXTURE: deliberately violates the architecture lint. Never imported, never run, never typechecked.
// arch-lint-expect: no-restricted-globals=7
void fetch('https://example.invalid/');
void globalThis.fetch('https://example.invalid/');
void global.fetch('https://example.invalid/');
void new WebSocket('wss://example.invalid/');
void new EventSource('https://example.invalid/');
void new XMLHttpRequest();
void globalThis.WebSocket;
