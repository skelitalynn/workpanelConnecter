#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bootstrapRelay, closeDb, createRelayServer } from '../src/relay/server.js';
import { createWorkPanelUserAdapter } from '../src/relay/workpanelUserAdapter.js';
import { createWorkPanelHttp } from '../src/workpanelHttp.js';
import { startPersonalWorkPanelFixture } from './fixtures/personal-workpanel/server.js';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'connecter-personal-api-'));
let fixture;
let relay;

async function call(baseUrl, pathname, { method = 'GET', token, body, secure = true } = {}) {
  const headers = { accept: 'application/json' };
  if (secure) headers['x-forwarded-proto'] = 'https';
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

try {
  fixture = await startPersonalWorkPanelFixture({ port: 0 });
  const config = {
    listen: { host: '127.0.0.1', port: 0 },
    db: { path: path.join(tempRoot, 'connector.db') },
    auth: { tokens: ['legacy-ops-token'] },
    pets: [],
    backends: {},
    personalAccess: {
      defaultEnvironmentId: '8080',
      sessionTtlSeconds: 604800,
      allowInsecureLoginForTests: false,
      environments: {
        '8080': { baseUrl: fixture.baseUrl, role: 'production' },
        '8081': { baseUrl: fixture.baseUrl, role: 'canary' },
      },
    },
  };
  const masterKey = Buffer.alloc(32, 5);
  await bootstrapRelay({ config, dbPath: config.db.path, resume: false });
  const adapter = createWorkPanelUserAdapter({
    environments: config.personalAccess.environments,
    http: createWorkPanelHttp(),
  });
  const created = createRelayServer({ config, masterKey, userAdapter: adapter });
  relay = created.server;
  await new Promise((resolve, reject) => {
    relay.once('error', reject);
    relay.listen(0, '127.0.0.1', resolve);
  });
  const relayBase = `http://127.0.0.1:${relay.address().port}`;

  const environments = await call(relayBase, '/v1/user-environments');
  assert.equal(environments.status, 200);
  assert.equal(environments.body.defaultEnvironmentId, '8080');

  const insecure = await call(relayBase, '/v1/user-sessions', {
    method: 'POST',
    secure: false,
    body: {
      environmentId: '8080',
      username: 'alice',
      password: 'fixture-alice-password',
      deviceId: 'fixture-device-0001',
    },
  });
  assert.equal(insecure.status, 400);

  const wrongPassword = await call(relayBase, '/v1/user-sessions', {
    method: 'POST',
    body: {
      environmentId: '8080',
      username: 'alice',
      password: 'wrong',
      deviceId: 'fixture-device-0001',
    },
  });
  assert.equal(wrongPassword.status, 401);

  const aliceLogin = await call(relayBase, '/v1/user-sessions', {
    method: 'POST',
    body: {
      environmentId: '8080',
      username: 'alice',
      password: 'fixture-alice-password',
      deviceId: 'fixture-device-0001',
    },
  });
  assert.equal(aliceLogin.status, 201);
  assert.equal(aliceLogin.body.user.environmentId, '8080');
  const aliceToken = aliceLogin.body.token;

  const aliceGroups = await call(relayBase, '/v1/user-groups', { token: aliceToken });
  assert.deepEqual(
    aliceGroups.body.groups.map((group) => group.id).sort(),
    ['group-alpha', 'group-shared']
  );
  const forbidden = await call(relayBase, '/v1/user-groups/group-beta', {
    token: aliceToken,
  });
  assert.equal(forbidden.status, 403);

  const meWithTamperedEnvironment = await call(
    relayBase,
    '/v1/user-me?environmentId=8081',
    { token: aliceToken }
  );
  assert.equal(meWithTamperedEnvironment.body.environmentId, '8080');

  const canaryLogin = await call(relayBase, '/v1/user-sessions', {
    method: 'POST',
    body: {
      environmentId: '8081',
      username: 'bob',
      password: 'fixture-bob-password',
      deviceId: 'fixture-device-0002',
    },
  });
  assert.equal(canaryLogin.status, 201);
  assert.equal(canaryLogin.body.user.environmentId, '8081');

  const oldToken = await call(relayBase, '/v1/user-me', { token: 'legacy-ops-token' });
  assert.equal(oldToken.status, 401);

  console.log('PERSONAL_SESSION_GATE_OK');
} finally {
  if (relay?.listening) await new Promise((resolve) => relay.close(resolve));
  closeDb();
  if (fixture) await fixture.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
