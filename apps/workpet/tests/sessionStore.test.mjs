import assert from 'node:assert/strict';
import { createSessionStore } from '../ui/sessionStore.js';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    dump: () => JSON.stringify([...values]),
  };
}

const storage = memoryStorage();
const credentials = new Map();
const calls = [];
const invoke = async (command, args) => {
  calls.push({ command, args });
  if (command === 'save_session_credential') credentials.set(args.account, args.token);
  if (command === 'load_session_credential') return credentials.get(args.account) ?? null;
  if (command === 'delete_session_credential') credentials.delete(args.account);
};
const store = createSessionStore({
  invoke,
  storage,
  randomUuid: () => 'device-00000000-0000-4000-8000-000000000001',
});

const deviceId = store.getDeviceId();
assert.equal(deviceId, store.getDeviceId());
assert.ok(storage.dump().includes(deviceId));

const target = { connecterBaseUrl: 'https://www.coffeecookie.online', environmentId: '8080' };
assert.equal(await store.load(target), null);
await store.save({ ...target, token: 'fixture-secure-token' });
assert.equal(await store.load(target), 'fixture-secure-token');
assert.equal(storage.dump().includes('fixture-secure-token'), false);
await store.delete(target);
assert.equal(await store.load(target), null);

let revoked = false;
const failingStore = createSessionStore({
  storage: memoryStorage(),
  randomUuid: () => 'device-00000000-0000-4000-8000-000000000002',
  invoke: async (command) => {
    if (command === 'save_session_credential') throw new Error('credential store unavailable');
  },
});
await assert.rejects(
  () =>
    failingStore.commitLogin({
      ...target,
      token: 'token-that-must-be-rolled-back',
      revoke: async () => {
        revoked = true;
      },
    }),
  /credential store unavailable/
);
assert.equal(revoked, true);

assert.ok(calls.some((call) => call.command === 'delete_session_credential'));

const lifecycleStorage = memoryStorage();
const lifecycleCredentials = new Map();
const lifecycleCalls = [];
const lifecycleStore = createSessionStore({
  storage: lifecycleStorage,
  randomUuid: () => 'device-00000000-0000-4000-8000-000000000003',
  invoke: async (command, args) => {
    if (command === 'save_session_credential') lifecycleCredentials.set(args.account, args.token);
    if (command === 'load_session_credential') return lifecycleCredentials.get(args.account) ?? null;
    if (command === 'delete_session_credential') lifecycleCredentials.delete(args.account);
  },
});
const oldTarget = { ...target, username: 'alice' };
const nextTarget = { ...target, environmentId: '8081', username: 'bob' };
await lifecycleStore.commitLogin({ ...oldTarget, token: 'old-session-token' });
await lifecycleStore.commitLogin({
  ...nextTarget,
  token: 'next-session-token',
  revokePrevious: async (previous, previousToken) => {
    lifecycleCalls.push({ previous, previousToken });
  },
});
assert.equal(lifecycleCalls.length, 1);
assert.equal(lifecycleCalls[0].previous.username, 'alice');
assert.equal(lifecycleCalls[0].previousToken, 'old-session-token');
assert.equal(await lifecycleStore.load(oldTarget), null);
assert.equal(await lifecycleStore.load(nextTarget), 'next-session-token');

let unreachableRevokeCalled = false;
await lifecycleStore.logout({
  target: nextTarget,
  revoke: async () => {
    unreachableRevokeCalled = true;
    throw new Error('server unreachable');
  },
});
assert.equal(unreachableRevokeCalled, true);
assert.equal(await lifecycleStore.load(nextTarget), null);
assert.equal(lifecycleStorage.dump().includes('next-session-token'), false);

console.log('WORKPET_SESSION_STORE_OK');
