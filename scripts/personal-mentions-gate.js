#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bootstrapRelay, closeDb, createRelayServer } from '../src/relay/server.js';
import { startPersonalWorkPanelFixture } from './fixtures/personal-workpanel/server.js';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'connecter-personal-mentions-'));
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

async function send(baseUrl, token, suffix, mentionMemberIds) {
  return api(baseUrl, '/v1/user-groups/group-alpha/messages', {
    method: 'POST',
    token,
    body: {
      clientMessageId: `mentions-gate-${suffix.padEnd(20, '0')}`,
      content: `Mention contract ${suffix}`,
      mentionMemberIds,
    },
  });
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
      environments: { '8080': { baseUrl: fixture.baseUrl, role: 'production' } },
    },
  };
  const masterKey = Buffer.alloc(32, 7);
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
      deviceId: 'mentions-fixture-device-0001',
    },
  });
  assert.equal(login.status, 201);
  const token = login.body.token;

  const detail = await api(baseUrl, '/v1/user-groups/group-alpha', { token });
  assert.deepEqual(
    detail.body.members
      .filter((member) => member.displayName === 'Reviewer')
      .map((member) => member.kind)
      .sort(),
    ['agent', 'user']
  );
  assert.equal(
    detail.body.members.find((member) => member.id === 'agent-disabled').active,
    false
  );

  const userMention = await send(baseUrl, token, 'user', ['member-carol']);
  assert.equal(userMention.status, 201);
  assert.deepEqual(userMention.body.runIds, []);

  const agentMention = await send(baseUrl, token, 'agent', ['agent-reviewer']);
  assert.equal(agentMention.status, 201);
  assert.equal(agentMention.body.runIds.length, 1);

  const invalidMention = await send(baseUrl, token, 'invalid', ['member-missing']);
  assert.equal(invalidMention.status, 400);
  assert.equal(invalidMention.body.code, 'BAD_REQUEST');
  const inactiveMention = await send(baseUrl, token, 'inactive', ['agent-disabled']);
  assert.equal(inactiveMention.status, 400);

  console.log('PERSONAL_MENTIONS_MEMBERSHIP_OK');

  fixture.setAgentRunBehavior('agent-reviewer', {
    status: 'completed',
    delta: 'must not escape',
    token: 'must not escape',
  });
  fixture.setAgentRunBehavior('agent-coder', {
    status: 'failed',
    error: 'fixture coder failure',
    chunk: 'must not escape',
  });
  const multiAgent = await send(baseUrl, token, 'multi-agent', [
    'agent-reviewer',
    'agent-coder',
  ]);
  assert.equal(multiAgent.status, 201);
  assert.equal(multiAgent.body.runIds.length, 2);
  assert.equal(fixture.getLastMessageRequest().content, 'Mention contract multi-agent');
  assert.deepEqual(fixture.getLastMessageRequest().mentionMemberIds, [
    'agent-reviewer',
    'agent-coder',
  ]);
  const statuses = [];
  for (const runId of multiAgent.body.runIds) {
    const response = await api(
      baseUrl,
      `/v1/user-agent-runs/${encodeURIComponent(runId)}`,
      { token }
    );
    assert.equal(response.status, 200);
    assert.deepEqual(Object.keys(response.body).sort(), ['error', 'id', 'status']);
    statuses.push(response.body.status);
  }
  assert.deepEqual(statuses.sort(), ['completed', 'failed']);

  fixture.revokeGroup('user-alice', 'group-alpha');
  const revokedRun = await api(
    baseUrl,
    `/v1/user-agent-runs/${encodeURIComponent(multiAgent.body.runIds[0])}`,
    { token }
  );
  assert.equal(revokedRun.status, 403);

  console.log('PERSONAL_MENTIONS_MULTI_AGENT_OK');
} finally {
  if (relay?.listening) await new Promise((resolve) => relay.close(resolve));
  closeDb();
  if (fixture) await fixture.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
