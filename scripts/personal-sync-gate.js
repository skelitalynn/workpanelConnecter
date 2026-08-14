#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bootstrapRelay, closeDb, createRelayServer } from '../src/relay/server.js';
import { startPersonalWorkPanelFixture } from './fixtures/personal-workpanel/server.js';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'connecter-personal-sync-'));
let fixture;
let relay;

async function api(baseUrl, pathname, { method = 'GET', token, body } = {}) {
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
      permissionCacheTtlSeconds: 60,
      environments: { '8080': { baseUrl: fixture.baseUrl, role: 'production' } },
    },
  };
  const masterKey = Buffer.alloc(32, 8);
  await bootstrapRelay({ config, dbPath: config.db.path, resume: false });
  relay = createRelayServer({ config, masterKey }).server;
  await new Promise((resolve, reject) => {
    relay.once('error', reject);
    relay.listen(0, '127.0.0.1', resolve);
  });
  const baseUrl = `http://127.0.0.1:${relay.address().port}`;
  const login = await api(baseUrl, '/v1/user-sessions', {
    method: 'POST',
    body: {
      environmentId: '8080',
      username: 'alice',
      password: 'fixture-alice-password',
      deviceId: 'sync-fixture-device-000001',
    },
  });
  assert.equal(login.status, 201);
  const token = login.body.token;

  const baseline = await api(baseUrl, '/v1/user-sync?limit=50', { token });
  assert.equal(baseline.status, 200);
  assert.ok(baseline.body.nextCursor);
  assert.equal(
    baseline.body.events.some((event) => event.type === 'message.created'),
    false
  );

  const alphaMessage = fixture.pushMessage('group-alpha', 'member-carol', 'Alpha update');
  const sharedMessage = fixture.pushMessage('group-shared', 'member-bob-shared', 'Shared update');
  const ownMessage = fixture.pushMessage('group-alpha', 'member-alice', 'Own update');
  const reminderStartedAt = Date.now();
  const resumed = await api(
    baseUrl,
    `/v1/user-sync?cursor=${encodeURIComponent(baseline.body.nextCursor)}&limit=50`,
    { token }
  );
  assert.equal(resumed.status, 200);
  assert.deepEqual(
    resumed.body.events
      .filter((event) => event.type === 'message.created')
      .map((event) => event.message.id)
      .sort(),
    [alphaMessage.id, sharedMessage.id, ownMessage.id].sort()
  );
  assert.equal(
    resumed.body.events.find((event) => event.message?.id === ownMessage.id)?.message?.isOwn,
    true
  );
  assert.ok(Date.now() - reminderStartedAt <= 5_000, 'mock reminders must be visible within 5s');

  const duplicatePoll = await api(
    baseUrl,
    `/v1/user-sync?cursor=${encodeURIComponent(resumed.body.nextCursor)}&limit=50`,
    { token }
  );
  assert.equal(
    duplicatePoll.body.events.some((event) => event.type === 'message.created'),
    false
  );

  const marked = await api(baseUrl, '/v1/user-groups/group-alpha/read', {
    method: 'POST',
    token,
    body: { throughMessageId: alphaMessage.id },
  });
  assert.equal(marked.status, 204);

  fixture.revokeGroup('user-alice', 'group-shared');
  const permissionSync = await api(baseUrl, '/v1/user-sync?limit=50', { token });
  assert.equal(
    permissionSync.body.events.some((event) => event.type === 'permissions.changed'),
    true
  );

  console.log('PERSONAL_SYNC_CURSOR_OK');
  console.log('PERSONAL_SYNC_READ_PERMISSION_OK');
  console.log('PERSONAL_SYNC_REMINDER_LATENCY_OK');
} finally {
  if (relay?.listening) await new Promise((resolve) => relay.close(resolve));
  closeDb();
  if (fixture) await fixture.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
