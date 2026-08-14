#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bootstrapRelay, closeDb, createRelayServer } from '../src/relay/server.js';
import { createWorkPanelUserAdapter } from '../src/relay/workpanelUserAdapter.js';
import { createWorkPanelHttp } from '../src/workpanelHttp.js';
import { startPersonalWorkPanelFixture } from './fixtures/personal-workpanel/server.js';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'connecter-personal-chat-'));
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

async function login(baseUrl, username, password, environmentId = '8080') {
  const response = await api(baseUrl, '/v1/user-sessions', {
    method: 'POST',
    body: {
      environmentId,
      username,
      password,
      deviceId: `fixture-device-${username.padEnd(16, '0')}`,
    },
  });
  assert.equal(response.status, 201);
  return response.body.token;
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
      environments: {
        '8080': { baseUrl: fixture.baseUrl, role: 'production' },
        '8081': { baseUrl: fixture.baseUrl, role: 'canary' },
      },
    },
  };
  const masterKey = Buffer.alloc(32, 6);
  await bootstrapRelay({ config, dbPath: config.db.path, resume: false });
  const userAdapter = createWorkPanelUserAdapter({
    environments: config.personalAccess.environments,
    http: createWorkPanelHttp(),
  });
  relay = createRelayServer({ config, masterKey, userAdapter }).server;
  await new Promise((resolve, reject) => {
    relay.once('error', reject);
    relay.listen(0, '127.0.0.1', resolve);
  });
  const baseUrl = `http://127.0.0.1:${relay.address().port}`;
  const token = await login(baseUrl, 'alice', 'fixture-alice-password');

  const groupDetail = await api(baseUrl, '/v1/user-groups/group-alpha', { token });
  assert.equal(groupDetail.status, 200);
  assert.equal(
    groupDetail.body.members.find((member) => member.id === 'member-alice')?.self,
    true
  );
  assert.equal(
    groupDetail.body.members.find((member) => member.id === 'member-carol')?.self,
    false
  );

  const latest = await api(baseUrl, '/v1/user-groups/group-alpha/messages?limit=10', {
    token,
  });
  assert.equal(latest.status, 200);
  assert.equal(latest.body.messages.length, 10);
  assert.equal(latest.body.hasMore, true);
  assert.ok(latest.body.previousCursor);
  assert.deepEqual(
    [...latest.body.messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    latest.body.messages
  );

  const older = await api(
    baseUrl,
    `/v1/user-groups/group-alpha/messages?limit=10&before=${encodeURIComponent(latest.body.previousCursor)}`,
    { token }
  );
  assert.equal(older.status, 200);
  assert.equal(older.body.messages.length, 10);
  assert.equal(
    older.body.messages.some((message) =>
      latest.body.messages.some((latestMessage) => latestMessage.id === message.id)
    ),
    false
  );
  assert.ok(older.body.messages.at(-1).createdAt < latest.body.messages[0].createdAt);

  console.log('PERSONAL_CHAT_HISTORY_OK');

  const sent = await api(baseUrl, '/v1/user-groups/group-alpha/messages', {
    method: 'POST',
    token,
    body: {
      clientMessageId: 'client-message-alice-0001',
      content: 'Alice sends through WorkPet',
      mentionMemberIds: [],
    },
  });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.status, 'accepted');
  assert.ok(sent.body.messageId);
  assert.deepEqual(sent.body.runIds, []);
  assert.equal(sent.body.idempotent, false);

  const afterSend = await api(baseUrl, '/v1/user-groups/group-alpha/messages?limit=10', {
    token,
  });
  const echoed = afterSend.body.messages.find((message) => message.id === sent.body.messageId);
  assert.equal(echoed.content, 'Alice sends through WorkPet');
  assert.equal(echoed.sender.id, 'member-alice');

  console.log('PERSONAL_CHAT_SEND_AS_SELF_OK');

  const replay = await api(baseUrl, '/v1/user-groups/group-alpha/messages', {
    method: 'POST',
    token,
    body: {
      clientMessageId: 'client-message-alice-0001',
      content: 'Alice sends through WorkPet',
      mentionMemberIds: [],
    },
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.idempotent, true);
  assert.equal(replay.body.messageId, sent.body.messageId);

  const conflict = await api(baseUrl, '/v1/user-groups/group-alpha/messages', {
    method: 'POST',
    token,
    body: {
      clientMessageId: 'client-message-alice-0001',
      content: 'Different content with reused key',
      mentionMemberIds: [],
    },
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, 'CONFLICT');

  const afterReplay = await api(baseUrl, '/v1/user-groups/group-alpha/messages?limit=50', {
    token,
  });
  assert.equal(
    afterReplay.body.messages.filter(
      (message) => message.content === 'Alice sends through WorkPet'
    ).length,
    1
  );

  console.log('PERSONAL_CHAT_IDEMPOTENCY_OK');

  const forbiddenSend = await api(baseUrl, '/v1/user-groups/group-beta/messages', {
    method: 'POST',
    token,
    body: {
      clientMessageId: 'client-message-forbidden-001',
      content: 'Alice must not send here',
      mentionMemberIds: [],
    },
  });
  assert.equal(forbiddenSend.status, 403);

  fixture.failNextMessage(503);
  const temporarilyFailed = await api(baseUrl, '/v1/user-groups/group-alpha/messages', {
    method: 'POST',
    token,
    body: {
      clientMessageId: 'client-message-retry-0001',
      content: 'Keep this draft for manual retry',
      mentionMemberIds: [],
    },
  });
  assert.equal(temporarilyFailed.status, 502);
  const retried = await api(baseUrl, '/v1/user-groups/group-alpha/messages', {
    method: 'POST',
    token,
    body: {
      clientMessageId: 'client-message-retry-0001',
      content: 'Keep this draft for manual retry',
      mentionMemberIds: [],
    },
  });
  assert.equal(retried.status, 201);
  assert.equal(retried.body.idempotent, false);

  console.log('PERSONAL_CHAT_FAILURE_BOUNDARY_OK');
} finally {
  if (relay?.listening) await new Promise((resolve) => relay.close(resolve));
  closeDb();
  if (fixture) await fixture.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
