#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bootstrapRelay, closeDb, createRelayServer } from '../src/relay/server.js';
import { db } from '../src/relay/db.js';
import { cleanupUserSessions } from '../src/relay/userSessions.js';
import { startPersonalWorkPanelFixture } from './fixtures/personal-workpanel/server.js';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'connecter-session-lifecycle-'));
let fixture;
let relay;

async function call(baseUrl, pathname, { method = 'GET', token, body } = {}) {
  const headers = { accept: 'application/json', 'x-forwarded-proto': 'https' };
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

async function startRelay(config, masterKey) {
  await bootstrapRelay({ config, dbPath: config.db.path, resume: false });
  const created = createRelayServer({ config, masterKey });
  relay = created.server;
  await new Promise((resolve, reject) => {
    relay.once('error', reject);
    relay.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${relay.address().port}`;
}

async function stopRelay() {
  if (relay?.listening) await new Promise((resolve) => relay.close(resolve));
  relay = null;
  closeDb();
}

try {
  fixture = await startPersonalWorkPanelFixture({ port: 0 });
  const config = {
    listen: { host: '127.0.0.1', port: 0 },
    db: { path: path.join(tempRoot, 'connector.db') },
    auth: { tokens: [] },
    pets: [],
    backends: {},
    personalAccess: {
      defaultEnvironmentId: '8080',
      sessionTtlSeconds: 604800,
      environments: { '8080': { baseUrl: fixture.baseUrl, role: 'production' } },
    },
  };
  const masterKey = Buffer.alloc(32, 11);
  let baseUrl = await startRelay(config, masterKey);
  const login = (deviceId) =>
    call(baseUrl, '/v1/user-sessions', {
      method: 'POST',
      body: {
        environmentId: '8080',
        username: 'alice',
        password: 'fixture-alice-password',
        deviceId,
      },
    });
  const deviceA = await login('lifecycle-device-00000001');
  const deviceB = await login('lifecycle-device-00000002');
  assert.equal(deviceA.status, 201);
  assert.equal(deviceB.status, 201);
  assert.notEqual(deviceA.body.token, deviceB.body.token);

  await stopRelay();
  baseUrl = await startRelay(config, masterKey);
  assert.equal((await call(baseUrl, '/v1/user-me', { token: deviceA.body.token })).status, 200);
  assert.equal((await call(baseUrl, '/v1/user-me', { token: deviceB.body.token })).status, 200);

  assert.equal(
    (
      await call(baseUrl, '/v1/user-sessions/current/revoke', {
        method: 'POST',
        token: deviceA.body.token,
      })
    ).status,
    204
  );
  assert.equal(
    (
      await call(baseUrl, '/v1/user-sessions/current/revoke', {
        method: 'POST',
        token: deviceA.body.token,
      })
    ).status,
    204
  );
  assert.equal((await call(baseUrl, '/v1/user-me', { token: deviceA.body.token })).status, 401);
  assert.equal((await call(baseUrl, '/v1/user-me', { token: deviceB.body.token })).status, 200);

  const expired = await login('lifecycle-device-00000003');
  assert.equal(expired.status, 201);
  db()
    .prepare('UPDATE user_sessions SET expires_at = ? WHERE connector_token_hash = ?')
    .run('2000-01-01T00:00:00.000Z', (await import('../src/relay/userSessions.js')).hashConnectorToken(expired.body.token));
  assert.equal((await call(baseUrl, '/v1/user-me', { token: expired.body.token })).status, 401);

  fixture.invalidateUser('user-alice');
  assert.equal((await call(baseUrl, '/v1/user-groups', { token: deviceB.body.token })).status, 401);
  assert.equal(
    db()
      .prepare('SELECT status FROM user_sessions WHERE connector_token_hash = ?')
      .get((await import('../src/relay/userSessions.js')).hashConnectorToken(deviceB.body.token))
      .status,
    'upstream_invalid'
  );

  const cleanup = cleanupUserSessions(db(), new Date('2026-08-15T00:00:00.000Z'));
  assert.ok(cleanup.expired >= 0);

  console.log('PERSONAL_SESSION_MULTI_DEVICE_OK');
  console.log('PERSONAL_SESSION_RESTART_REVOKE_OK');
  console.log('PERSONAL_SESSION_EXPIRY_UPSTREAM_OK');
} finally {
  await stopRelay();
  if (fixture) await fixture.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
