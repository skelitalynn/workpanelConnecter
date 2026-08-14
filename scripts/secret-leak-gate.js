#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, openDb } from '../src/relay/db.js';
import { createUserSession } from '../src/relay/userSessions.js';
import { createSessionStore } from '../apps/workpet/ui/sessionStore.js';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'connecter-secret-leak-'));
const password = 'test-password-must-never-persist';
const upstreamToken = 'test-upstream-token-must-be-encrypted';
const connectorToken = 'test-connector-token-must-be-hashed';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    dump: () => JSON.stringify([...values]),
  };
}

try {
  const database = openDb(path.join(tempRoot, 'connector.db'));
  createUserSession({
    database,
    identity: {
      environmentId: '8080',
      wpUserId: 'secret-test-user',
      username: 'secret-test',
      upstreamToken,
    },
    deviceId: 'secret-test-device-000001',
    masterKey: Buffer.alloc(32, 13),
    connectorToken,
  });
  closeDb();

  const configPath = path.join(tempRoot, 'relay-config.json');
  const logPath = path.join(tempRoot, 'relay.log');
  fs.writeFileSync(
    configPath,
    JSON.stringify({ personalAccess: { defaultEnvironmentId: '8080' } }),
    'utf8'
  );
  fs.writeFileSync(logPath, 'personal login completed without credential logging\n', 'utf8');

  const ordinaryStorage = memoryStorage();
  const credentialVault = new Map();
  const store = createSessionStore({
    storage: ordinaryStorage,
    randomUuid: () => 'secret-test-device-000001',
    invoke: async (command, args) => {
      if (command === 'save_session_credential') credentialVault.set(args.account, args.token);
      if (command === 'load_session_credential') return credentialVault.get(args.account) ?? null;
      if (command === 'delete_session_credential') credentialVault.delete(args.account);
    },
  });
  await store.commitLogin({
    connecterBaseUrl: 'https://connector.invalid',
    environmentId: '8080',
    username: 'secret-test',
    token: connectorToken,
  });

  const persisted = fs
    .readdirSync(tempRoot)
    .map((name) => fs.readFileSync(path.join(tempRoot, name)))
    .map((buffer) => buffer.toString('latin1'))
    .join('\n');
  for (const secret of [password, upstreamToken, connectorToken]) {
    assert.equal(persisted.includes(secret), false, `persisted files leaked ${secret}`);
    assert.equal(ordinaryStorage.dump().includes(secret), false, `ordinary storage leaked ${secret}`);
  }
  assert.equal(credentialVault.size, 1);

  console.log('PERSONAL_SECRET_DB_CONFIG_LOG_OK');
  console.log('WORKPET_SECRET_STORAGE_BOUNDARY_OK');
} finally {
  closeDb();
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
