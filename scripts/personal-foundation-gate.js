#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { closeDb, openDb } from '../src/relay/db.js';
import {
  decryptUpstreamToken,
  encryptUpstreamToken,
  loadSessionMasterKey,
} from '../src/relay/sessionCrypto.js';
import { PersonalApiError, serializePersonalError } from '../src/relay/errors.js';
import { assertSecureLoginTransport } from '../src/relay/transportGuard.js';
import { createWorkPanelHttp } from '../src/workpanelHttp.js';
import { createWorkPanelUserAdapter } from '../src/relay/workpanelUserAdapter.js';
import { startPersonalWorkPanelFixture } from './fixtures/personal-workpanel/server.js';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'connecter-personal-foundation-'));
const migrationCount = fs
  .readdirSync(new URL('../src/relay/migrations/', import.meta.url))
  .filter((name) => /^\d+-.+\.sql$/.test(name)).length;

function tableNames(database) {
  return database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => row.name);
}

try {
  const dbPath = path.join(tempRoot, 'upgrade.db');
  const legacy = new DatabaseSync(dbPath);
  legacy.exec('CREATE TABLE legacy_probe (value TEXT NOT NULL);');
  legacy.prepare('INSERT INTO legacy_probe (value) VALUES (?)').run('preserve-me');
  legacy.close();

  let database = openDb(dbPath);
  const names = tableNames(database);
  for (const required of [
    'workpanel_users',
    'user_sessions',
    'session_group_cursors',
    'message_dedup',
    'user_agent_runs',
  ]) {
    assert.ok(names.includes(required), `migration must create ${required}`);
  }
  assert.equal(
    database.prepare('SELECT value FROM legacy_probe').get().value,
    'preserve-me',
    'migration must preserve legacy data'
  );
  assert.equal(
    database.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get().count,
    migrationCount,
    'all known migrations must be recorded exactly once'
  );
  closeDb();

  database = openDb(dbPath);
  assert.equal(
    database.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get().count,
    migrationCount,
    'migration set must be idempotent'
  );
  closeDb();

  const futurePath = path.join(tempRoot, 'future.db');
  const future = new DatabaseSync(futurePath);
  future.exec(`
    CREATE TABLE schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO schema_migrations (version, name) VALUES (999, 'future');
  `);
  future.close();

  assert.throws(
    () => openDb(futurePath),
    /newer migration version/i,
    'unknown future migrations must refuse startup'
  );

  const masterKey = loadSessionMasterKey('CONNECTER_TEST_MASTER_KEY', {
    CONNECTER_TEST_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
  });
  const secretToken = 'fixture-upstream-token-never-log';
  const encrypted = encryptUpstreamToken(secretToken, masterKey);
  assert.equal(JSON.stringify(encrypted).includes(secretToken), false);
  assert.equal(decryptUpstreamToken(encrypted, masterKey), secretToken);
  assert.throws(
    () =>
      decryptUpstreamToken(
        { ...encrypted, tag: Buffer.alloc(16, 1).toString('base64') },
        masterKey
      ),
    (error) =>
      error.code === 'SESSION_SECRET_INVALID' &&
      !String(error.message).includes(secretToken)
  );
  assert.throws(
    () =>
      loadSessionMasterKey('CONNECTER_TEST_MASTER_KEY', {
        CONNECTER_TEST_MASTER_KEY: Buffer.alloc(16).toString('base64'),
      }),
    /32-byte/
  );

  const secretDbPath = path.join(tempRoot, 'secret.db');
  database = openDb(secretDbPath);
  database
    .prepare(
      `INSERT INTO workpanel_users
       (id, environment_id, wp_user_id, username) VALUES (?, ?, ?, ?)`
    )
    .run('wp-user-1', '8080', 'user-alice', 'alice');
  database
    .prepare(
      `INSERT INTO user_sessions
       (id, user_id, device_id, environment_id, connector_token_hash,
        upstream_token_ciphertext, upstream_token_nonce, upstream_token_tag, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      'usess-1',
      'wp-user-1',
      'device-1',
      '8080',
      'fixture-connector-token-hash',
      encrypted.ciphertext,
      encrypted.nonce,
      encrypted.tag,
      '2099-01-08T00:00:00.000Z'
    );
  closeDb();
  assert.equal(fs.readFileSync(secretDbPath).includes(Buffer.from(secretToken)), false);

  assert.doesNotThrow(() =>
    assertSecureLoginTransport({
      socket: { remoteAddress: '127.0.0.1' },
      headers: { 'x-forwarded-proto': 'https' },
    })
  );
  assert.throws(
    () =>
      assertSecureLoginTransport({
        socket: { remoteAddress: '203.0.113.7' },
        headers: { 'x-forwarded-proto': 'https' },
      }),
    (error) => error.code === 'SECURE_TRANSPORT_REQUIRED'
  );
  assert.throws(
    () =>
      assertSecureLoginTransport({
        socket: { remoteAddress: '127.0.0.1' },
        headers: { 'x-forwarded-proto': 'http' },
      }),
    (error) => error.code === 'SECURE_TRANSPORT_REQUIRED'
  );
  assert.doesNotThrow(() =>
    assertSecureLoginTransport(
      { socket: { remoteAddress: '203.0.113.7' }, headers: {} },
      { allowInsecureLoginForTests: true }
    )
  );

  const leakedSecret = 'password-must-not-leak';
  const serialized = serializePersonalError(
    new PersonalApiError('INVALID_CREDENTIALS', `upstream rejected ${leakedSecret}`)
  );
  assert.equal(serialized.status, 401);
  assert.equal(serialized.body.code, 'INVALID_CREDENTIALS');
  assert.equal(JSON.stringify(serialized).includes(leakedSecret), false);

  let capturedRequest = null;
  const http = createWorkPanelHttp({
    fetchImpl: async (url, options) => {
      capturedRequest = { url, options };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true }),
      };
    },
  });
  const httpResult = await http.requestJson('https://panel.example/api/groups', {
    token: 'fixture-http-token',
    method: 'POST',
    body: { groupId: 'group-alpha' },
    timeoutMs: 100,
  });
  assert.deepEqual(httpResult, { ok: true, status: 200, json: { ok: true } });
  assert.equal(capturedRequest.options.headers.authorization, 'Bearer fixture-http-token');
  assert.equal(capturedRequest.options.body, JSON.stringify({ groupId: 'group-alpha' }));

  const adapterCalls = [];
  const adapter = createWorkPanelUserAdapter({
    environments: {
      '8080': { baseUrl: 'https://panel.example:8080' },
      '8081': { baseUrl: 'https://panel.example:8081' },
    },
    http: {
      requestJson: async (url, options = {}) => {
        adapterCalls.push({ url, options });
        if (url.endsWith('/api/auth/login')) {
          return { ok: true, status: 200, json: { token: 'upstream-jwt' } };
        }
        if (url.endsWith('/api/auth/verify')) {
          return { ok: true, status: 200, json: { sub: 'user-alice', username: 'alice' } };
        }
        if (url.endsWith('/api/groups/group-alpha')) {
          return {
            ok: true,
            status: 200,
            json: {
              group: { id: 'group-alpha', name: 'Alpha' },
              members: [
                { id: 'member-alice', kind: 'user', isActive: true, authUserId: 'user-alice' },
                { id: 'member-bob', kind: 'user', isActive: true, authUserId: 'user-bob' },
              ],
              messages: [],
            },
          };
        }
        if (url.endsWith('/api/groups')) {
          return { ok: true, status: 200, json: [{ id: 'group-alpha', name: 'Alpha' }] };
        }
        if (url.endsWith('/api/messages') && options.method === 'POST') {
          return { ok: true, status: 200, json: { message: { id: 'message-new' }, runIds: [] } };
        }
        throw new Error(`unexpected fixture request ${url}`);
      },
    },
  });
  const identity = await adapter.login('8080', 'alice', 'fixture-password');
  assert.equal(identity.wpUserId, 'user-alice');
  assert.equal(identity.environmentId, '8080');
  assert.ok(adapterCalls[0].url.startsWith('https://panel.example:8080/'));
  await adapter.sendMessage(identity, 'group-alpha', 'hello', []);
  const sendCall = adapterCalls.find((call) => call.url.endsWith('/api/messages'));
  assert.equal(sendCall.options.body.senderMemberId, 'member-alice');
  assert.throws(
    () => adapter.syncEvents(identity, null, 50),
    (error) => error.code === 'UPSTREAM_UNAVAILABLE'
  );

  const exampleConfig = JSON.parse(
    fs.readFileSync(new URL('../config/relay.example.json', import.meta.url), 'utf8')
  );
  assert.equal(exampleConfig.personalAccess.defaultEnvironmentId, '8080');
  assert.equal(new URL(exampleConfig.personalAccess.environments['8080'].baseUrl).port, '8080');
  assert.equal(new URL(exampleConfig.personalAccess.environments['8081'].baseUrl).port, '8081');
  assert.equal(new URL(exampleConfig.backends.prod.baseUrl).port, '8080');
  assert.equal(new URL(exampleConfig.backends.canary.baseUrl).port, '8081');

  const fixture = await startPersonalWorkPanelFixture({ port: 0 });
  try {
    const fixtureHttp = createWorkPanelHttp();
    const loginResult = await fixtureHttp.requestJson(`${fixture.baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'alice', password: 'fixture-alice-password' },
    });
    assert.equal(loginResult.ok, true);
    const fixtureToken = loginResult.json.token;
    const groupsResult = await fixtureHttp.requestJson(`${fixture.baseUrl}/api/groups`, {
      token: fixtureToken,
    });
    assert.deepEqual(
      groupsResult.json.map((group) => group.id).sort(),
      ['group-alpha', 'group-shared']
    );
    const messageBody = {
      groupId: 'group-alpha',
      senderMemberId: 'member-alice',
      content: '@Reviewer check this',
      mentionMemberIds: ['agent-reviewer'],
      clientMessageId: 'client-message-1',
    };
    const firstSend = await fixtureHttp.requestJson(`${fixture.baseUrl}/api/messages`, {
      method: 'POST',
      token: fixtureToken,
      body: messageBody,
    });
    const retrySend = await fixtureHttp.requestJson(`${fixture.baseUrl}/api/messages`, {
      method: 'POST',
      token: fixtureToken,
      body: messageBody,
    });
    assert.equal(firstSend.json.message.id, retrySend.json.message.id);
    assert.equal(firstSend.json.runIds.length, 1);

    fixture.revokeGroup('user-alice', 'group-alpha');
    const forbidden = await fixtureHttp.requestJson(
      `${fixture.baseUrl}/api/groups/group-alpha`,
      { token: fixtureToken }
    );
    assert.equal(forbidden.status, 403);
  } finally {
    await fixture.close();
  }

  console.log('PERSONAL_FOUNDATION_MIGRATION_OK');
  console.log('PERSONAL_FOUNDATION_CRYPTO_OK');
  console.log('PERSONAL_FOUNDATION_BOUNDARY_OK');
  console.log('PERSONAL_FOUNDATION_HTTP_OK');
  console.log('PERSONAL_FOUNDATION_ADAPTER_OK');
  console.log('PERSONAL_FOUNDATION_FIXTURE_OK');
  console.log('PERSONAL_FOUNDATION_GATE_OK');
} finally {
  closeDb();
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
