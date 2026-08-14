import assert from 'node:assert/strict';
import { createPersonalConnecterClient } from '../ui/connecterApi.js';

const requests = [];
const fetchImpl = async (url, options = {}) => {
  requests.push({ url, options });
  return {
    ok: true,
    status: url.endsWith('/v1/user-sessions') ? 201 : 200,
    json: async () => ({ ok: true }),
  };
};

const client = createPersonalConnecterClient({
  connecterBaseUrl: 'https://www.coffeecookie.online/',
  fetchImpl,
});
await client.environments();
await client.login({
  environmentId: '8080',
  username: 'alice',
  password: 'fixture-password',
  deviceId: 'fixture-device-0001',
});
client.setToken('fixture-user-session-token');
await client.me();
await client.groups();
await client.group('group/with slash');
await client.revoke();
await client.messages('group-alpha', { before: 'opaque cursor', limit: 25 });
const outgoing = {
  clientMessageId: 'client-message-retry-0001',
  content: 'retry me',
  mentionMemberIds: [],
};
await client.sendMessage('group-alpha', outgoing);
await client.sendMessage('group-alpha', outgoing);
await client.agentRun('run/with slash');
await client.sync({ cursor: 'opaque sync', limit: 100 });
await client.markRead('group-alpha', 'message-100');
await client.revokeToken('previous-device-session-token');

assert.equal(requests[0].url, 'https://www.coffeecookie.online/v1/user-environments');
assert.equal(requests[0].options.headers.Authorization, undefined);
assert.equal(JSON.parse(requests[1].options.body).environmentId, '8080');
assert.equal(requests[2].options.headers.Authorization, 'Bearer fixture-user-session-token');
assert.ok(requests[4].url.endsWith('/v1/user-groups/group%2Fwith%20slash'));
assert.equal(requests[5].options.method, 'POST');
assert.ok(
  requests[6].url.endsWith(
    '/v1/user-groups/group-alpha/messages?before=opaque+cursor&limit=25'
  )
);
assert.deepEqual(JSON.parse(requests[7].options.body), outgoing);
assert.deepEqual(JSON.parse(requests[8].options.body), outgoing);
assert.ok(requests[9].url.endsWith('/v1/user-agent-runs/run%2Fwith%20slash'));
assert.ok(requests[10].url.endsWith('/v1/user-sync?cursor=opaque+sync&limit=100'));
assert.equal(requests[11].options.method, 'POST');
assert.deepEqual(JSON.parse(requests[11].options.body), {
  throughMessageId: 'message-100',
});
assert.equal(requests[12].options.headers.Authorization, 'Bearer previous-device-session-token');
assert.equal(requests[12].options.method, 'POST');

let sessionInvalidEvents = 0;
const invalidClient = createPersonalConnecterClient({
  connecterBaseUrl: 'https://www.coffeecookie.online',
  token: 'expired-session-token',
  onSessionInvalid: () => {
    sessionInvalidEvents += 1;
  },
  fetchImpl: async () => ({
    ok: false,
    status: 401,
    json: async () => ({ error: 'expired', code: 'SESSION_INVALID' }),
  }),
});
await assert.rejects(() => invalidClient.sync(), (error) => error.code === 'SESSION_INVALID');
assert.equal(sessionInvalidEvents, 1);
console.log('WORKPET_CONNECTER_API_OK');
