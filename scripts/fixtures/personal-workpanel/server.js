#!/usr/bin/env node
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const USERS = [
  { id: 'user-alice', username: 'alice', password: 'fixture-alice-password' },
  { id: 'user-bob', username: 'bob', password: 'fixture-bob-password' },
];

const GROUPS = [
  { id: 'group-alpha', name: 'Alpha' },
  { id: 'group-beta', name: 'Beta' },
  { id: 'group-shared', name: 'Shared' },
];

const MEMBERS = {
  'group-alpha': [
    { id: 'member-alice', kind: 'user', displayName: 'Alice', isActive: true, authUserId: 'user-alice' },
    { id: 'member-carol', kind: 'user', displayName: 'Carol', isActive: true, authUserId: 'user-carol' },
    { id: 'member-reviewer', kind: 'user', displayName: 'Reviewer', isActive: true, authUserId: 'user-reviewer' },
    { id: 'agent-reviewer', kind: 'agent', displayName: 'Reviewer', isActive: true },
    { id: 'agent-coder', kind: 'agent', displayName: 'Coder', isActive: true },
    { id: 'agent-disabled', kind: 'agent', displayName: 'Disabled', isActive: false },
  ],
  'group-beta': [
    { id: 'member-bob', kind: 'user', displayName: 'Bob', isActive: true, authUserId: 'user-bob' },
    { id: 'member-dave', kind: 'user', displayName: 'Dave', isActive: true, authUserId: 'user-dave' },
    { id: 'agent-reviewer-beta', kind: 'agent', displayName: 'Reviewer', isActive: true },
  ],
  'group-shared': [
    { id: 'member-alice-shared', kind: 'user', displayName: 'Alice', isActive: true, authUserId: 'user-alice' },
    { id: 'member-bob-shared', kind: 'user', displayName: 'Bob', isActive: true, authUserId: 'user-bob' },
    { id: 'agent-helper', kind: 'agent', displayName: 'Helper', isActive: true },
  ],
};

function initialPermissions() {
  return new Map([
    ['user-alice', new Set(['group-alpha', 'group-shared'])],
    ['user-bob', new Set(['group-beta', 'group-shared'])],
  ]);
}

function initialMessages() {
  return new Map(
    GROUPS.map((group) => [
      group.id,
      Array.from({ length: 25 }, (_, index) => ({
        id: `${group.id}-message-${String(index + 1).padStart(2, '0')}`,
        groupId: group.id,
        senderMemberId: MEMBERS[group.id][0].id,
        content: `Fixture message ${index + 1}`,
        status: 'sent',
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
        parentRunId: null,
        hasThinking: false,
        hasArtifact: false,
      })),
    ])
  );
}

function json(res, status, body) {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(raw),
  });
  res.end(raw);
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

function tokenUser(req) {
  const value = String(req.headers.authorization || '');
  const token = value.startsWith('Bearer ') ? value.slice(7) : '';
  return USERS.find((user) => token === `fixture-token-${user.id}`) || null;
}

function timestampValue(value) {
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function startPersonalWorkPanelFixture({ host = '127.0.0.1', port = 0 } = {}) {
  const invalidUsers = new Set();
  let permissions = initialPermissions();
  let messages = initialMessages();
  let unread = new Map([
    ['user-alice:group-alpha', 2],
    ['user-alice:group-shared', 1],
    ['user-bob:group-beta', 1],
    ['user-bob:group-shared', 0],
  ]);
  let runs = new Map();
  let dedup = new Map();
  let sequence = 0;
  let nextMessageFailure = null;
  let agentRunBehaviors = new Map();
  let lastMessageRequest = null;
  let groupListCount = 0;

  function hasAccess(userId, groupId) {
    return permissions.get(userId)?.has(groupId) === true;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://fixture.local');
      const pathname = url.pathname.replace(/\/+$/, '') || '/';

      if (req.method === 'GET' && pathname === '/api/health') {
        return json(res, 200, { ok: true });
      }
      if (req.method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJson(req);
        const user = USERS.find(
          (candidate) => candidate.username === body.username && candidate.password === body.password
        );
        if (!user) return json(res, 401, { error: 'invalid credentials' });
        return json(res, 200, { token: `fixture-token-${user.id}` });
      }

      const user = tokenUser(req);
      if (user && invalidUsers.has(user.id)) return json(res, 401, { error: 'unauthorized' });
      if (!user) return json(res, 401, { error: 'unauthorized' });

      if (req.method === 'GET' && pathname === '/api/auth/verify') {
        return json(res, 200, { sub: user.id, username: user.username, isAdmin: false });
      }
      if (req.method === 'GET' && pathname === '/api/groups') {
        groupListCount += 1;
        const visible = GROUPS.filter((group) => hasAccess(user.id, group.id)).map((group) => ({
          ...group,
          unreadCount: unread.get(`${user.id}:${group.id}`) || 0,
        }));
        return json(res, 200, visible);
      }

      const groupMatch = /^\/api\/groups\/([^/]+)$/.exec(pathname);
      if (req.method === 'GET' && groupMatch) {
        const groupId = decodeURIComponent(groupMatch[1]);
        if (!hasAccess(user.id, groupId)) return json(res, 403, { error: 'forbidden' });
        const group = GROUPS.find((candidate) => candidate.id === groupId);
        if (!group) return json(res, 404, { error: 'not found' });
        unread.set(`${user.id}:${groupId}`, 0);
        const all = messages.get(groupId) || [];
        return json(res, 200, {
          group,
          members: MEMBERS[groupId],
          messages: all.slice(-20),
          runs: [...runs.values()].filter((run) => run.groupId === groupId),
          messagesHasMore: all.length > 20,
          messagesTotal: all.length,
        });
      }

      const historyMatch = /^\/api\/groups\/([^/]+)\/messages$/.exec(pathname);
      if (req.method === 'GET' && historyMatch) {
        const groupId = decodeURIComponent(historyMatch[1]);
        if (!hasAccess(user.id, groupId)) return json(res, 403, { error: 'forbidden' });
        const beforeCreatedAt = url.searchParams.get('beforeCreatedAt');
        const beforeId = url.searchParams.get('beforeId');
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 200);
        if (!beforeCreatedAt || !beforeId) return json(res, 400, { error: 'cursor required' });
        const eligible = (messages.get(groupId) || []).filter(
          (message) =>
            timestampValue(message.createdAt) < timestampValue(beforeCreatedAt) ||
            (timestampValue(message.createdAt) === timestampValue(beforeCreatedAt) &&
              message.id < beforeId)
        );
        const page = eligible.slice(-limit);
        return json(res, 200, { messages: page, hasMore: eligible.length > page.length });
      }

      const membersMatch = /^\/api\/groups\/([^/]+)\/members$/.exec(pathname);
      if (req.method === 'GET' && membersMatch) {
        const groupId = decodeURIComponent(membersMatch[1]);
        if (!hasAccess(user.id, groupId)) return json(res, 403, { error: 'forbidden' });
        return json(res, 200, MEMBERS[groupId] || []);
      }

      const readMatch = /^\/api\/groups\/([^/]+)\/read$/.exec(pathname);
      if (req.method === 'PUT' && readMatch) {
        const groupId = decodeURIComponent(readMatch[1]);
        if (!hasAccess(user.id, groupId)) return json(res, 403, { error: 'forbidden' });
        unread.set(`${user.id}:${groupId}`, 0);
        return json(res, 200, { ok: true });
      }

      const runsMatch = /^\/api\/groups\/([^/]+)\/runs(?:\/active)?$/.exec(pathname);
      if (req.method === 'GET' && runsMatch) {
        const groupId = decodeURIComponent(runsMatch[1]);
        if (!hasAccess(user.id, groupId)) return json(res, 403, { error: 'forbidden' });
        return json(res, 200, [...runs.values()].filter((run) => run.groupId === groupId));
      }

      if (req.method === 'POST' && pathname === '/api/messages') {
        const body = await readJson(req);
        lastMessageRequest = structuredClone(body);
        if (!hasAccess(user.id, body.groupId)) return json(res, 403, { error: 'forbidden' });
        const members = MEMBERS[body.groupId] || [];
        const sender = members.find(
          (member) =>
            member.id === body.senderMemberId &&
            member.kind === 'user' &&
            member.isActive &&
            member.authUserId === user.id
        );
        if (!sender) return json(res, 403, { error: 'invalid sender' });
        if (nextMessageFailure) {
          const status = nextMessageFailure;
          nextMessageFailure = null;
          return json(res, status, { error: 'fixture upstream failure' });
        }
        const dedupKey = body.clientMessageId ? `${user.id}:${body.clientMessageId}` : null;
        if (dedupKey && dedup.has(dedupKey)) return json(res, 200, dedup.get(dedupKey));

        sequence += 1;
        const message = {
          id: `fixture-new-message-${sequence}`,
          groupId: body.groupId,
          senderMemberId: sender.id,
          content: String(body.content || ''),
          status: 'sent',
          createdAt: new Date(Date.UTC(2026, 0, 2, 0, sequence)).toISOString(),
          parentRunId: null,
          hasThinking: false,
          hasArtifact: false,
        };
        messages.get(body.groupId).push(message);
        const runIds = [];
        for (const memberId of body.mentionMemberIds || []) {
          const member = members.find((candidate) => candidate.id === memberId);
          if (member?.kind !== 'agent' || !member.isActive) continue;
          const runId = `fixture-run-${++sequence}`;
          runIds.push(runId);
          runs.set(runId, {
            id: runId,
            groupId: body.groupId,
            agentMemberId: memberId,
            status: 'completed',
            ...(agentRunBehaviors.get(memberId) || {}),
          });
        }
        const result = { message, runIds };
        if (dedupKey) dedup.set(dedupKey, result);
        return json(res, 200, result);
      }

      return json(res, 404, { error: 'not found' });
    } catch {
      return json(res, 500, { error: 'fixture server error' });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();

  return {
    baseUrl: `http://${host}:${address.port}`,
    revokeGroup(userId, groupId) {
      permissions.get(userId)?.delete(groupId);
    },
    invalidateUser(userId) {
      invalidUsers.add(userId);
    },
    failNextMessage(status = 503) {
      nextMessageFailure = status;
    },
    setAgentRunBehavior(memberId, behavior) {
      agentRunBehaviors.set(memberId, { ...behavior });
    },
    groupListCount() {
      return groupListCount;
    },
    getLastMessageRequest() {
      return lastMessageRequest ? structuredClone(lastMessageRequest) : null;
    },
    pushMessage(groupId, senderMemberId, content, options = {}) {
      sequence += 1;
      const message = {
        id: options.id || `fixture-pushed-message-${sequence}`,
        groupId,
        senderMemberId,
        content: String(content || ''),
        status: 'sent',
        createdAt:
          options.createdAt || new Date(Date.UTC(2026, 0, 3, 0, sequence)).toISOString(),
        parentRunId: options.parentRunId || null,
        hasThinking: false,
        hasArtifact: false,
      };
      messages.get(groupId)?.push(message);
      const sender = (MEMBERS[groupId] || []).find((member) => member.id === senderMemberId);
      for (const [userId, allowed] of permissions) {
        if (!allowed.has(groupId) || sender?.authUserId === userId) continue;
        const key = `${userId}:${groupId}`;
        unread.set(key, (unread.get(key) || 0) + 1);
      }
      return structuredClone(message);
    },
    reset() {
      permissions = initialPermissions();
      messages = initialMessages();
      unread = new Map();
      runs = new Map();
      dedup = new Map();
      sequence = 0;
      nextMessageFailure = null;
      agentRunBehaviors = new Map();
      lastMessageRequest = null;
      groupListCount = 0;
    },
    close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fixture = await startPersonalWorkPanelFixture({
    port: Number(process.env.PERSONAL_WP_FIXTURE_PORT || 19081),
  });
  console.log(`personal WorkPanel fixture listening ${fixture.baseUrl}`);
}
