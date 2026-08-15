#!/usr/bin/env node
/**
 * 个人通道性能门禁（本地 fixture，不打真实 8080/8081）。
 * 覆盖：2–3 并发用户、2 秒轮询配置、95% 消息 5 秒内可见、
 * 权限缓存 ≤60 秒、历史首屏 3 秒。60 秒登录只记录人工方法，不伪造结果。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapRelay, closeDb, createRelayServer } from '../src/relay/server.js';
import { startPersonalWorkPanelFixture } from './fixtures/personal-workpanel/server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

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

async function login(baseUrl, username, password, deviceId) {
  const response = await api(baseUrl, '/v1/user-sessions', {
    method: 'POST',
    body: { environmentId: '8080', username, password, deviceId },
  });
  assert.equal(response.status, 201, `${username} login`);
  return response.body.token;
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'connecter-personal-perf-'));
let fixture;
let relay;

try {
  fixture = await startPersonalWorkPanelFixture({ port: 0 });
  const example = JSON.parse(
    fs.readFileSync(path.join(root, 'apps/workpet/config.example.json'), 'utf8')
  );
  const mainJs = fs.readFileSync(path.join(root, 'apps/workpet/ui/main.js'), 'utf8');
  const relayExample = JSON.parse(
    fs.readFileSync(path.join(root, 'config/relay.example.json'), 'utf8')
  );
  assert.equal(example.pollIntervalMs, 2000);
  assert.match(mainJs, /pollIntervalMs \|\| 2000/);
  assert.equal(relayExample.personalAccess.permissionCacheTtlSeconds, 60);
  assert.ok(
    relayExample.personalAccess.permissionCacheTtlSeconds <= 60,
    'configured permission cache must not exceed 60s'
  );

  const config = {
    listen: { host: '127.0.0.1', port: 0 },
    db: { path: path.join(tempRoot, 'connector.db') },
    auth: { tokens: [] },
    pets: [],
    backends: {},
    personalAccess: {
      defaultEnvironmentId: '8080',
      permissionCacheTtlSeconds: 1,
      allowInsecureLoginForTests: true,
      environments: { '8080': { baseUrl: fixture.baseUrl, role: 'production' } },
    },
  };
  const masterKey = Buffer.alloc(32, 17);
  await bootstrapRelay({ config, dbPath: config.db.path, resume: false });
  relay = createRelayServer({ config, masterKey }).server;
  await new Promise((resolve, reject) => {
    relay.once('error', reject);
    relay.listen(0, '127.0.0.1', resolve);
  });
  const baseUrl = `http://127.0.0.1:${relay.address().port}`;

  const [aliceToken, bobToken] = await Promise.all([
    login(baseUrl, 'alice', 'fixture-alice-password', 'perf-device-alice-00001'),
    login(baseUrl, 'bob', 'fixture-bob-password', 'perf-device-bob-0000001'),
  ]);
  const concurrent = await Promise.all([
    api(baseUrl, '/v1/user-groups', { token: aliceToken }),
    api(baseUrl, '/v1/user-groups', { token: bobToken }),
  ]);
  assert.equal(concurrent[0].status, 200);
  assert.equal(concurrent[1].status, 200);
  assert.deepEqual(
    concurrent[0].body.groups.map((group) => group.id).sort(),
    ['group-alpha', 'group-shared']
  );
  assert.deepEqual(
    concurrent[1].body.groups.map((group) => group.id).sort(),
    ['group-beta', 'group-shared']
  );

  const historyStarted = Date.now();
  const history = await api(baseUrl, '/v1/user-groups/group-alpha/messages?limit=20', {
    token: aliceToken,
  });
  const historyMs = Date.now() - historyStarted;
  assert.equal(history.status, 200);
  assert.ok(Array.isArray(history.body.messages) && history.body.messages.length > 0);
  assert.ok(historyMs <= 3000, `history first screen ${historyMs}ms`);

  const baseline = await api(baseUrl, '/v1/user-sync?limit=50', { token: aliceToken });
  assert.equal(baseline.status, 200);
  const pushed = [];
  for (let index = 0; index < 20; index += 1) {
    pushed.push(fixture.pushMessage('group-alpha', 'member-carol', `perf-visible-${index}`));
  }
  const visibleStarted = Date.now();
  const seen = new Set();
  while (Date.now() - visibleStarted <= 5000) {
    const synced = await api(
      baseUrl,
      `/v1/user-sync?cursor=${encodeURIComponent(baseline.body.nextCursor)}&limit=50`,
      { token: aliceToken }
    );
    assert.equal(synced.status, 200);
    for (const event of synced.body.events || []) {
      if (event.type === 'message.created') seen.add(event.message.id);
    }
    if (pushed.every((message) => seen.has(message.id))) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const visibleCount = pushed.filter((message) => seen.has(message.id)).length;
  const visibleRatio = visibleCount / pushed.length;
  const visibleMs = Date.now() - visibleStarted;
  assert.ok(visibleRatio >= 0.95, `visible ratio ${visibleRatio} in ${visibleMs}ms`);

  const afterWarm = fixture.groupListCount();
  await api(baseUrl, '/v1/user-groups', { token: aliceToken });
  await api(baseUrl, '/v1/user-groups', { token: aliceToken });
  assert.equal(
    fixture.groupListCount(),
    afterWarm,
    'permission cache should reuse GET /api/groups within TTL'
  );
  await new Promise((resolve) => setTimeout(resolve, 1100));
  await api(baseUrl, '/v1/user-groups', { token: aliceToken });
  assert.equal(
    fixture.groupListCount(),
    afterWarm + 1,
    'permission cache must refresh by 60s (test TTL=1s)'
  );

  console.log('\nPERSONAL_PERFORMANCE_GATE_OK');
  console.log(
    JSON.stringify(
      {
        at: new Date().toISOString(),
        concurrentUsers: 2,
        pollIntervalMs: 2000,
        historyFirstScreenMs: historyMs,
        messageVisibleMs: visibleMs,
        messageVisibleRatio: visibleRatio,
        permissionCacheTtlSecondsConfigured: 60,
        permissionCacheTtlSecondsExercised: 1,
        humanLoginSixtySeconds: {
          method:
            '在 WorkPet 选择 8080，输入账号密码，等待群列表出现并打开一个授权群。用秒表记录从打开登录页到首屏可发送的时间，阈值 60 秒。',
          result: 'not-run',
          reason: '人工步骤，本门禁不伪造登录耗时',
        },
      },
      null,
      2
    )
  );
} finally {
  if (relay) relay.close();
  closeDb();
  if (fixture) await fixture.close();
}
