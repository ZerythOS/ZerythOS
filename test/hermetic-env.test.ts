// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyHermeticEnv, isAllowedEnvName, makeHermeticDirs } from './support/hermetic-env.ts';

const AMBIENT = {
  SSH_AUTH_SOCK: '/tmp/ssh-x/agent.1',
  DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
  DOCKER_HOST: 'unix:///var/run/docker.sock',
  ANTHROPIC_API_KEY: 'sk-ant-SECRET',
  OPENAI_API_KEY: 'sk-SECRET',
  GITHUB_TOKEN: 'ghp_SECRET',
  NPM_TOKEN: 'npm_SECRET',
  npm_config__authToken: 'SECRET',
  AWS_ACCESS_KEY_ID: 'AKIASECRET',
  AWS_SECRET_ACCESS_KEY: 'SECRET',
  GOOGLE_APPLICATION_CREDENTIALS: '/opt/creds/key.json',
  KUBECONFIG: '/opt/creds/kube-config',
  GIT_ASKPASS: '/usr/bin/askpass',
  GPG_AGENT_INFO: '/run/user/1000/gnupg/S.gpg-agent',
  MY_VENDOR_SECRET: 'x',
  ZERYTH_DEBUG: '1',
  HTTPS_PROXY: 'http://proxy:3128',
  LD_PRELOAD: '/tmp/evil.so',
  NODE_OPTIONS: '--require /tmp/evil.js',
  NODE_EXTRA_CA_CERTS: '/tmp/ca.pem',
};

describe('hermetic env is an allowlist (C5)', () => {
  it('drops every ambient credential, socket and proxy variable, whatever its name', () => {
    const env: NodeJS.ProcessEnv = { ...AMBIENT, PATH: '/usr/bin', LANG: 'C.UTF-8', LC_ALL: 'C', VITEST_WORKER_ID: '1' };
    applyHermeticEnv(env, makeHermeticDirs(mkdtempSync(join(tmpdir(), 'zeryth-henv-'))));
    for (const k of Object.keys(AMBIENT)) expect(env[k], k).toBeUndefined();
    expect(Object.keys(env).filter((k) => !isAllowedEnvName(k))).toEqual([]);
  });

  it('keeps what a test process needs and points HOME and XDG at the temp dirs', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin', LANG: 'C.UTF-8', LC_ALL: 'C', TZ: 'UTC', CI: 'true', VITEST_POOL_ID: '2', HOME: '/root' };
    const dirs = makeHermeticDirs(mkdtempSync(join(tmpdir(), 'zeryth-henv-')));
    applyHermeticEnv(env, dirs);
    expect(env['PATH']).toBe('/usr/bin');
    expect(env['LC_ALL']).toBe('C');
    expect(env['VITEST_POOL_ID']).toBe('2');
    expect(env['HOME']).toBe(dirs.home);
    expect(env['XDG_CONFIG_HOME']).toBe(dirs.config);
  });

  it('an unknown future variable is dropped by default', () => {
    expect(isAllowedEnvName('SOME_NEW_VENDOR_THING')).toBe(false);
    expect(isAllowedEnvName('LC_ALL')).toBe(true);
    expect(isAllowedEnvName('VITEST_WORKER_ID')).toBe(true);
    expect(isAllowedEnvName('VITESTX')).toBe(false);
  });

  it('the real test process carries nothing outside the allowlist', () => {
    expect(Object.keys(process.env).filter((k) => !isAllowedEnvName(k))).toEqual([]);
  });
});
