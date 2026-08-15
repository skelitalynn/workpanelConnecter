import { requestWorkPanelJson } from '../workpanelHttp.js';
import { PersonalApiError } from './errors.js';

function trimBase(value) {
  return String(value || '').replace(/\/+$/, '');
}

function mapFailure(response, fallbackCode = 'UPSTREAM_UNAVAILABLE') {
  if (response?.status === 401) return new PersonalApiError('UPSTREAM_SESSION_INVALID');
  if (response?.status === 403) return new PersonalApiError('GROUP_FORBIDDEN');
  if (response?.status === 404) return new PersonalApiError('NOT_FOUND');
  if (response?.status >= 400 && response?.status < 500) {
    return new PersonalApiError('BAD_REQUEST');
  }
  return new PersonalApiError(fallbackCode);
}

function normalizeAgentRun(run) {
  const rawStatus = String(run?.status || '').toLowerCase();
  const status = ['queued', 'running', 'starting', 'processing'].includes(rawStatus)
    ? 'processing'
    : ['completed', 'succeeded', 'success'].includes(rawStatus)
      ? 'completed'
      : 'failed';
  return {
    id: String(run?.id || ''),
    status,
    error: status === 'failed' ? 'Agent run failed' : null,
  };
}

function definedFields(value, names) {
  return Object.fromEntries(
    names.filter((name) => value?.[name] !== undefined).map((name) => [name, value[name]])
  );
}

function normalizeSyncResult(result) {
  const events = [];
  for (const event of result?.events || []) {
    if (event?.type === 'agent.run' && event.run?.id) {
      events.push({ type: 'agent.run', run: normalizeAgentRun(event.run) });
    } else if (event?.type === 'message.created' && event.message?.id) {
      events.push({
        type: 'message.created',
        message: definedFields(event.message, [
          'id',
          'groupId',
          'senderMemberId',
          'content',
          'status',
          'createdAt',
          'parentRunId',
          'hasThinking',
          'hasArtifact',
          'mentionMemberIds',
          'runIds',
        ]),
      });
    } else if (event?.type === 'group.unread') {
      events.push({
        type: 'group.unread',
        groupId: String(event.groupId || ''),
        unreadCount: Math.max(0, Number(event.unreadCount) || 0),
      });
    } else if (event?.type === 'group.read') {
      events.push({
        type: 'group.read',
        groupId: String(event.groupId || ''),
        throughMessageId: String(event.throughMessageId || ''),
      });
    } else if (event?.type === 'permissions.changed') {
      events.push({ type: 'permissions.changed' });
    }
  }
  return { nextCursor: String(result?.nextCursor || ''), events };
}

export function createWorkPanelUserAdapter({
  environments,
  http,
  eventSource,
  permissionCacheTtlSeconds = 60,
  now = () => Date.now(),
} = {}) {
  const client = http || { requestJson: requestWorkPanelJson };
  const ttlMs = Math.min(60, Math.max(1, Number(permissionCacheTtlSeconds) || 60)) * 1000;
  const permissionCache = new Map();

  function cacheKey(identity) {
    return `${identity.sessionId || identity.wpUserId}:${identity.environmentId}`;
  }

  function environment(environmentId) {
    const selected = environments?.[environmentId];
    if (!selected || !trimBase(selected.baseUrl)) {
      throw new PersonalApiError('BAD_REQUEST', 'Unknown personal environment');
    }
    return { id: environmentId, baseUrl: trimBase(selected.baseUrl) };
  }

  function context(identity) {
    if (!identity?.upstreamToken || !identity?.wpUserId) {
      throw new PersonalApiError('SESSION_INVALID');
    }
    return { ...environment(identity.environmentId), token: identity.upstreamToken };
  }

  async function request(identity, path, options = {}) {
    const ctx = context(identity);
    let response;
    try {
      response = await client.requestJson(`${ctx.baseUrl}${path}`, {
        ...options,
        token: ctx.token,
      });
    } catch (error) {
      throw new PersonalApiError('UPSTREAM_UNAVAILABLE', 'WorkPanel request failed', {
        cause: error,
      });
    }
    if (!response?.ok) throw mapFailure(response);
    return response.json;
  }

  async function login(environmentId, username, password) {
    const env = environment(environmentId);
    let loginResponse;
    try {
      loginResponse = await client.requestJson(`${env.baseUrl}/api/auth/login`, {
        method: 'POST',
        body: { username, password },
      });
    } catch (error) {
      throw new PersonalApiError('UPSTREAM_UNAVAILABLE', 'WorkPanel login unavailable', {
        cause: error,
      });
    }
    if (!loginResponse?.ok || !loginResponse.json?.token) {
      if (loginResponse?.status === 401) throw new PersonalApiError('INVALID_CREDENTIALS');
      throw mapFailure(loginResponse, 'INVALID_CREDENTIALS');
    }
    const upstreamToken = loginResponse.json.token;
    const verifyResponse = await client.requestJson(`${env.baseUrl}/api/auth/verify`, {
      token: upstreamToken,
    });
    if (!verifyResponse?.ok || !verifyResponse.json?.sub) throw mapFailure(verifyResponse);
    return {
      environmentId,
      upstreamToken,
      wpUserId: String(verifyResponse.json.sub),
      username: String(verifyResponse.json.username || username),
      displayName: verifyResponse.json.displayName || verifyResponse.json.username || username,
      isAdmin: verifyResponse.json.isAdmin === true,
    };
  }

  async function listAuthorizedGroups(identity) {
    const key = cacheKey(identity);
    const cached = permissionCache.get(key);
    const ts = now();
    if (cached && cached.expiresAt > ts) return cached.groups;
    const groups = await request(identity, '/api/groups');
    if (!Array.isArray(groups)) throw new PersonalApiError('UPSTREAM_UNAVAILABLE');
    permissionCache.set(key, { groups, expiresAt: ts + ttlMs });
    return groups;
  }

  function invalidatePermissionCache(identity) {
    permissionCache.delete(cacheKey(identity));
  }

  async function getAuthorizedGroup(identity, groupId) {
    return request(identity, `/api/groups/${encodeURIComponent(groupId)}`);
  }

  async function listMessages(identity, groupId, before, limit = 50) {
    const params = new URLSearchParams();
    if (!before?.createdAt || !before?.id) throw new PersonalApiError('BAD_REQUEST');
    params.set('beforeCreatedAt', before.createdAt);
    params.set('beforeId', before.id);
    params.set('limit', String(Math.min(Math.max(Number(limit) || 50, 1), 200)));
    return request(
      identity,
      `/api/groups/${encodeURIComponent(groupId)}/messages?${params.toString()}`
    );
  }

  async function listGroupMembers(identity, groupId) {
    const members = await request(
      identity,
      `/api/groups/${encodeURIComponent(groupId)}/members`
    );
    if (!Array.isArray(members)) throw new PersonalApiError('UPSTREAM_UNAVAILABLE');
    return members;
  }

  async function listRecentMessages(identity, groupId, limit = 50) {
    return listMessages(
      identity,
      groupId,
      { createdAt: Number.MAX_SAFE_INTEGER, id: '\uffff' },
      limit
    );
  }

  function compareMessagePosition(left, right) {
    const leftTime = Number(left.createdAt);
    const rightTime = Number(right.createdAt);
    const timeOrder = Number.isFinite(leftTime) && Number.isFinite(rightTime)
      ? leftTime - rightTime
      : String(left.createdAt).localeCompare(String(right.createdAt));
    return timeOrder || String(left.id).localeCompare(String(right.id));
  }

  async function listMessagesAfter(identity, groupId, after, limit = 200) {
    let before = { createdAt: Number.MAX_SAFE_INTEGER, id: '\uffff' };
    let collected = [];
    for (let pageNumber = 0; pageNumber < 20 && collected.length < limit; pageNumber += 1) {
      const page = await listMessages(identity, groupId, before, Math.min(limit, 200));
      const pageMessages = Array.isArray(page.messages) ? page.messages : [];
      const newer = pageMessages.filter((message) => {
        if (!after) return true;
        return compareMessagePosition(message, after) > 0;
      });
      collected = [...newer, ...collected];
      const reachedCursor = after && pageMessages.some(
        (message) => compareMessagePosition(message, after) <= 0
      );
      if (!page.hasMore || reachedCursor || !pageMessages.length) break;
      const oldest = pageMessages[0];
      before = { createdAt: oldest.createdAt, id: oldest.id };
    }
    return collected.slice(-limit);
  }

  async function sendMessage(identity, groupId, content, mentionMemberIds = []) {
    const state = await getAuthorizedGroup(identity, groupId);
    const sender = (state?.members || []).find(
      (member) =>
        member.kind === 'user' &&
        member.isActive &&
        String(member.authUserId || member.auth_user_id || '') === String(identity.wpUserId)
    );
    if (!sender) throw new PersonalApiError('GROUP_FORBIDDEN', 'No sender for current user');
    return request(identity, '/api/messages', {
      method: 'POST',
      body: {
        groupId,
        senderMemberId: sender.id,
        content,
        mentionMemberIds,
      },
    });
  }

  async function markRead(identity, groupId) {
    return request(identity, `/api/groups/${encodeURIComponent(groupId)}/read`, {
      method: 'PUT',
      body: {},
    });
  }

  function syncEvents(identity, cursor, limit = 50) {
    context(identity);
    if (!eventSource?.syncEvents) {
      throw new PersonalApiError(
        'UPSTREAM_UNAVAILABLE',
        'WorkPanel incremental event source is not configured'
      );
    }
    const result = eventSource.syncEvents(identity, cursor, limit);
    return typeof result?.then === 'function'
      ? result.then(normalizeSyncResult)
      : normalizeSyncResult(result);
  }

  async function getAgentRun(identity, groupId, runId) {
    const groups = await listAuthorizedGroups(identity);
    if (!groups.some((group) => String(group.id) === String(groupId))) {
      throw new PersonalApiError('GROUP_FORBIDDEN');
    }
    const runs = await request(identity, `/api/groups/${encodeURIComponent(groupId)}/runs`);
    const list = Array.isArray(runs) ? runs : runs?.runs || [];
    const run = list.find((candidate) => String(candidate.id) === String(runId));
    if (!run) throw new PersonalApiError('NOT_FOUND');
    return normalizeAgentRun(run);
  }

  return {
    login,
    listAuthorizedGroups,
    invalidatePermissionCache,
    getAuthorizedGroup,
    listMessages,
    listGroupMembers,
    listRecentMessages,
    listMessagesAfter,
    sendMessage,
    markRead,
    syncEvents,
    getAgentRun,
  };
}
