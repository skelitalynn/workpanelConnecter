#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, openDb } from '../src/relay/db.js';
import {
  authenticateUserSession,
  createUserSession,
  revokeUserSession,
} from '../src/relay/userSessions.js';
import { authenticateUserRequest } from '../src/relay/userAuth.js';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'connecter-personal-session-'));
const dbPath = path.join(tempRoot, 'session.db');
const masterKey = Buffer.alloc(32, 9);
const now = new Date('2026-08-14T00:00:00.000Z');
const connectorToken = 'connector-session-token-with-at-least-32-bytes';
const upstreamToken = 'upstream-jwt-must-stay-encrypted';

try {
  let database = openDb(dbPath);
  const issued = createUserSession({
    database,
    identity: {
      environmentId: '8080',
      wpUserId: 'user-alice',
      username: 'alice',
      displayName: 'Alice',
      upstreamToken,
    },
    deviceId: 'fixture-device-0001',
    masterKey,
    now,
    connectorToken,
  });
  assert.equal(issued.connectorToken, connectorToken);
  assert.equal(issued.expiresAt, '2026-08-21T00:00:00.000Z');
  const stored = database.prepare('SELECT * FROM user_sessions WHERE id = ?').get(issued.id);
  assert.notEqual(stored.connector_token_hash, connectorToken);
  assert.equal(JSON.stringify(stored).includes(upstreamToken), false);
  closeDb();

  database = openDb(dbPath);
  const restored = authenticateUserSession({
    database,
    connectorToken,
    masterKey,
    now: new Date('2026-08-15T00:00:00.000Z'),
  });
  assert.equal(restored.kind, 'user');
  assert.equal(restored.wpUserId, 'user-alice');
  assert.equal(restored.upstreamToken, upstreamToken);
  assert.equal(restored.environmentId, '8080');
  const requestIdentity = authenticateUserRequest(
    { headers: { authorization: `Bearer ${connectorToken}` } },
    { database, masterKey, now: new Date('2026-08-15T00:00:00.000Z') }
  );
  assert.equal(requestIdentity.kind, 'user');
  assert.equal(requestIdentity.sessionId, issued.id);

  assert.throws(
    () =>
      authenticateUserSession({
        database,
        connectorToken: 'dev-pet-token-change-me',
        masterKey,
        now,
      }),
    (error) => error.code === 'SESSION_INVALID'
  );
  assert.throws(
    () =>
      authenticateUserRequest(
        { headers: { authorization: 'Bearer dev-ops-token-change-me' } },
        { database, masterKey, now }
      ),
    (error) => error.code === 'SESSION_INVALID'
  );

  assert.throws(
    () =>
      authenticateUserSession({
        database,
        connectorToken,
        masterKey,
        now: new Date('2026-08-21T00:00:00.001Z'),
      }),
    (error) => error.code === 'SESSION_INVALID'
  );
  assert.equal(
    database.prepare('SELECT status FROM user_sessions WHERE id = ?').get(issued.id).status,
    'expired'
  );

  const second = createUserSession({
    database,
    identity: {
      environmentId: '8081',
      wpUserId: 'user-alice',
      username: 'alice',
      displayName: 'Alice',
      upstreamToken: 'second-upstream-token',
    },
    deviceId: 'fixture-device-0001',
    masterKey,
    now,
    connectorToken: 'second-connector-session-token-32-bytes',
  });
  revokeUserSession(database, second.id, now);
  assert.throws(
    () =>
      authenticateUserSession({
        database,
        connectorToken: second.connectorToken,
        masterKey,
        now,
      }),
    (error) => error.code === 'SESSION_INVALID'
  );

  console.log('PERSONAL_SESSION_UNIT_OK');
} finally {
  closeDb();
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
