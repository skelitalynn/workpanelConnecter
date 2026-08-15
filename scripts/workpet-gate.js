#!/usr/bin/env node
/**
 * WorkPet 门禁：默认只跑本地范围/通道隔离（不打真实 :80/:8080/:8081）。
 * 旧 pet SDK 对线上中继的契约验证仅在 WORKPET_LIVE=1 时执行。
 *
 * 用法：npm run test:workpet
 * 线上：WORKPET_LIVE=1 WORKPET_BASE_URL=... WORKPET_TOKEN=... npm run test:workpet
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bootstrapRelay, closeDb, createRelayServer } from '../src/relay/server.js';
import { startPersonalWorkPanelFixture } from './fixtures/personal-workpanel/server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const _sdk = await import(
  pathToFileURL(path.join(root, 'apps/workpet/ui/connecterApi.js')).href
);
const { createConnecterClient } = _sdk.default || _sdk;

const checks = [];
function check(name, ok, extra = '') {
  checks.push({ name, ok });
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
}

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

function runScopeChecks() {
  const html = read('apps/workpet/ui/index.html');
  const main = read('apps/workpet/ui/main.js');
  const api = read('apps/workpet/ui/connecterApi.js');
  const tauri = read('apps/workpet/src-tauri/tauri.conf.json');
  const cargo = read('apps/workpet/src-tauri/Cargo.toml');
  const example = JSON.parse(read('apps/workpet/config.example.json'));
  const rustSources = fs
    .readdirSync(path.join(root, 'apps/workpet/src-tauri/src'))
    .filter((name) => name.endsWith('.rs'))
    .map((name) => read(`apps/workpet/src-tauri/src/${name}`))
    .join('\n');

  const ui = `${html}\n${main}`;
  const forbiddenUi = [
    '群管理',
    '创建群',
    '邀请成员',
    '附件',
    'type="file"',
    '搜索消息',
    '编辑消息',
    '删除消息',
    '表情回应',
    'emoji reaction',
    '开机自启',
  ];
  for (const needle of forbiddenUi) {
    check(`UI 不暴露 ${needle}`, !ui.toLowerCase().includes(needle.toLowerCase()));
  }

  const forbiddenApi = [
    '/attachments',
    '/search',
    '/reactions',
    '/invites',
    'createGroup',
    'uploadFile',
    'editMessage',
    'deleteMessage',
  ];
  for (const needle of forbiddenApi) {
    check(`个人 SDK 不暴露 ${needle}`, !api.includes(needle));
  }

  check('未注册开机自启插件', !/autostart/i.test(`${tauri}\n${cargo}\n${rustSources}`));
  check(
    '示例配置默认只有 Connector 地址',
    typeof example.connecterBaseUrl === 'string' &&
      example.legacyMode !== true &&
      example.token === undefined &&
      example.group === undefined &&
      example.agent === undefined
  );
  check('默认轮询 2 秒', example.pollIntervalMs === 2000);
}

async function jsonFetch(url, { method = 'GET', token, body } = {}) {
  const headers = { accept: 'application/json', 'x-forwarded-proto': 'https' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function runChannelIsolation() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workpet-gate-'));
  const fixture = await startPersonalWorkPanelFixture({ port: 0 });
  const petToken = 'workpet-gate-legacy-pet';
  const config = {
    listen: { host: '127.0.0.1', port: 0 },
    db: { path: path.join(tempRoot, 'connector.db') },
    auth: { tokens: [] },
    allowProdFromPet: false,
    backends: {
      canary: { baseUrl: fixture.baseUrl, kind: 'workpanel' },
    },
    defaults: { env: 'canary', group: 'Alpha', coordinatorAgentName: 'Reviewer' },
    pets: [
      {
        id: 'pet-workpet-gate',
        name: 'Gate Pet',
        token: petToken,
        groups: [
          {
            env: 'canary',
            groupId: 'group-alpha',
            groupName: 'Alpha',
            agentName: 'Reviewer',
          },
        ],
      },
    ],
    personalAccess: {
      defaultEnvironmentId: '8080',
      sessionTtlSeconds: 604800,
      allowInsecureLoginForTests: true,
      environments: {
        '8080': { baseUrl: fixture.baseUrl, role: 'production' },
      },
    },
  };
  const masterKey = Buffer.alloc(32, 11);
  await bootstrapRelay({ config, dbPath: config.db.path, resume: false });
  const created = createRelayServer({ config, masterKey });
  const relay = created.server;
  await new Promise((resolve, reject) => {
    relay.once('error', reject);
    relay.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${relay.address().port}`;
  try {
    const instances = await jsonFetch(`${base}/v1/instances`, { token: petToken });
    check('旧 pet token 仍可访问 /v1/instances', instances.status === 200);

    const personalMe = await jsonFetch(`${base}/v1/user-me`, { token: petToken });
    check('个人 /v1/user-me 拒绝旧 pet token', personalMe.status === 401);

    const personalGroups = await jsonFetch(`${base}/v1/user-groups`, { token: petToken });
    check('个人 /v1/user-groups 拒绝旧 pet token', personalGroups.status === 401);

    const login = await jsonFetch(`${base}/v1/user-sessions`, {
      method: 'POST',
      body: {
        environmentId: '8080',
        username: 'alice',
        password: 'fixture-alice-password',
        deviceId: 'workpet-gate-device-0001',
      },
    });
    check('个人登录成功', login.status === 201 && typeof login.body?.token === 'string');

    const petWithUser = await jsonFetch(`${base}/v1/instances`, { token: login.body.token });
    check('旧 pet 路由拒绝个人 session', petWithUser.status === 401 || petWithUser.status === 403);

    const outOfScope = await jsonFetch(`${base}/v1/user-groups/group-alpha/attachments`, {
      token: login.body.token,
    });
    check(
      '个人 API 不暴露附件路径',
      outOfScope.status === 404 || outOfScope.status === 401 || outOfScope.status === 405
    );
  } finally {
    await new Promise((resolve, reject) => {
      relay.close((error) => (error ? reject(error) : resolve()));
    });
    closeDb();
    await fixture.close();
  }
}

async function runLiveSdkIfRequested() {
  if (process.env.WORKPET_LIVE !== '1') {
    check('跳过线上 WorkPet SDK（未设置 WORKPET_LIVE=1）', true, '避免向真实中继发消息');
    return;
  }
  const BASE = process.env.WORKPET_BASE_URL || 'http://127.0.0.1:80';
  function loadToken() {
    if (process.env.WORKPET_TOKEN) return process.env.WORKPET_TOKEN;
    const cfgPath = path.join(root, 'config/relay.json');
    if (!fs.existsSync(cfgPath)) {
      throw new Error('WORKPET_TOKEN 未设置且 config/relay.json 不存在');
    }
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    const pet = (cfg.pets || [])[0];
    if (!pet?.token) throw new Error('config/relay.json 无 pets[0].token');
    return pet.token;
  }
  const token = loadToken();
  const relayCfg = JSON.parse(fs.readFileSync(path.join(root, 'config/relay.json'), 'utf8'));
  const d = relayCfg.defaults || {};
  const pet = (relayCfg.pets || [])[0] || {};
  const group = pet.groups?.[0]?.groupName || d.group;
  const agent = pet.groups?.[0]?.agentName || d.coordinatorAgentName;
  const client = createConnecterClient({
    connecterBaseUrl: BASE,
    token,
    env: 'canary',
    group,
    agent,
  });
  const msgId = 'msg_workpet_gate_' + Date.now();
  const h = await client.health();
  check('health', h.ok === true, JSON.stringify(h));
  const envs = await client.envs();
  check(
    'envs',
    Array.isArray(envs.envs) && envs.envs.some((e) => e.name === 'canary'),
    JSON.stringify(envs.envs.map((e) => e.name))
  );
  const inst = await client.instances();
  check('instances(pet)', Array.isArray(inst.instances) && inst.instances.length > 0, `${inst.instances.length} 实例`);
  const chat = await client.chat('workpet-gate ping（SDK 契约验证）', { id: msgId });
  const chatOk =
    chat.status === 'accepted' &&
    chat.messageId === msgId &&
    Array.isArray(chat.runIds) &&
    chat.runIds.length > 0;
  check('chat→accepted+runId', chatOk, `messageId=${chat.messageId} runIds=${(chat.runIds || []).join(',')}`);
  const msgs = await client.messages(0);
  const echoed = (msgs.messages || []).some((m) => m.id === msgId);
  check('messages 回显', echoed, `nextCursor=${msgs.nextCursor}`);
  const runId = chat.runIds[0];
  const run = await client.runs(runId);
  check('runs 查询', !!run && !!run.id, `status=${run.status || run.ack || 'n/a'}`);
}

try {
  runScopeChecks();
  await runChannelIsolation();
  await runLiveSdkIfRequested();
  const ok = checks.every((c) => c.ok);
  console.log(ok ? '\nWORKPET_GATE_OK' : '\nWORKPET_GATE_FAIL');
  process.exitCode = ok ? 0 : 1;
} catch (e) {
  console.error('\nWORKPET_GATE_FAIL —', e.message);
  if (e.body) console.error(JSON.stringify(e.body));
  if (e.stack) console.error(e.stack);
  process.exitCode = 1;
}
