import { PersonalApiError } from './errors.js';
import {
  cleanupUserSessions,
  createUserSession,
  revokeUserSession,
  revokeUserSessionByToken,
} from './userSessions.js';

function requiredString(value, field, min = 1, max = 1000) {
  if (typeof value !== 'string' || value.length < min || value.length > max) {
    throw new PersonalApiError('BAD_REQUEST', `Invalid ${field}`);
  }
  return value;
}

export function createUserHandlers({ config, database, masterKey, adapter, messaging }) {
  const personal = config.personalAccess || {};

  function environments() {
    const defaultEnvironmentId = personal.defaultEnvironmentId || '8080';
    return {
      status: 200,
      body: {
        defaultEnvironmentId,
        environments: Object.entries(personal.environments || {}).map(([id, value]) => ({
          id,
          purpose: value.role || (id === '8080' ? 'production' : 'canary'),
          default: id === defaultEnvironmentId,
        })),
      },
    };
  }

  async function login(body) {
    cleanupUserSessions(database);
    const allowed = new Set(['environmentId', 'username', 'password', 'deviceId']);
    if (!body || Object.keys(body).some((key) => !allowed.has(key))) {
      throw new PersonalApiError('BAD_REQUEST', 'Unexpected login field');
    }
    const environmentId = requiredString(body.environmentId, 'environmentId', 4, 4);
    if (!personal.environments?.[environmentId]) {
      throw new PersonalApiError('BAD_REQUEST', 'Unknown environment');
    }
    const username = requiredString(body.username, 'username', 1, 200);
    const password = requiredString(body.password, 'password', 1, 1000);
    const deviceId = requiredString(body.deviceId, 'deviceId', 16, 200);
    const identity = await adapter.login(environmentId, username, password);
    const issued = createUserSession({
      database,
      identity,
      deviceId,
      masterKey,
      ttlMs: Number(personal.sessionTtlSeconds || 604800) * 1000,
    });
    return {
      status: 201,
      body: {
        token: issued.connectorToken,
        expiresAt: issued.expiresAt,
        user: {
          ...issued.user,
          environmentId: issued.environmentId,
          expiresAt: issued.expiresAt,
        },
      },
    };
  }

  function me(identity) {
    return {
      status: 200,
      body: {
        id: identity.wpUserId,
        username: identity.username,
        displayName: identity.displayName || null,
        environmentId: identity.environmentId,
        expiresAt: identity.expiresAt,
      },
    };
  }

  async function groups(identity) {
    const items = await adapter.listAuthorizedGroups(identity);
    return { status: 200, body: { groups: items } };
  }

  async function group(identity, groupId) {
    const state = await adapter.getAuthorizedGroup(identity, groupId);
    const currentMember = (state.members || []).find(
      (member) =>
        member.kind === 'user' &&
        member.isActive === true &&
        String(member.authUserId || member.auth_user_id || '') === String(identity.wpUserId)
    );
    if (!currentMember) throw new PersonalApiError('GROUP_FORBIDDEN');
    return {
      status: 200,
      body: {
        id: state.group?.id || groupId,
        name: state.group?.name || '',
        currentMemberId: currentMember.id,
        members: (state.members || []).map((member) => ({
          id: member.id,
          displayName: member.displayName,
          kind: member.kind,
          active: member.isActive === true,
        })),
      },
    };
  }

  async function messages(identity, groupId, query) {
    const result = await messaging.listMessages(identity, groupId, query);
    return { status: 200, body: result };
  }

  async function sendMessage(identity, groupId, body) {
    const allowed = new Set(['clientMessageId', 'content', 'mentionMemberIds']);
    if (!body || Object.keys(body).some((key) => !allowed.has(key))) {
      throw new PersonalApiError('BAD_REQUEST', 'Unexpected message field');
    }
    const clientMessageId = requiredString(
      body.clientMessageId,
      'clientMessageId',
      16,
      200
    );
    const content = requiredString(body.content, 'content', 1, 20000);
    if (
      !Array.isArray(body.mentionMemberIds) ||
      body.mentionMemberIds.length > 50 ||
      body.mentionMemberIds.some((id) => typeof id !== 'string') ||
      new Set(body.mentionMemberIds).size !== body.mentionMemberIds.length
    ) {
      throw new PersonalApiError('BAD_REQUEST', 'Invalid mention members');
    }
    const result = await messaging.sendMessage(identity, groupId, {
      clientMessageId,
      content,
      mentionMemberIds: body.mentionMemberIds,
    });
    return { status: result.idempotent ? 200 : 201, body: result };
  }

  async function agentRun(identity, runId) {
    const result = await messaging.getAgentRun(identity, runId);
    return { status: 200, body: result };
  }

  async function sync(identity, query) {
    const result = await messaging.sync(identity, query);
    return { status: 200, body: result };
  }

  async function markRead(identity, groupId, body) {
    const allowed = new Set(['throughMessageId']);
    if (!body || Object.keys(body).some((key) => !allowed.has(key))) {
      throw new PersonalApiError('BAD_REQUEST', 'Unexpected read field');
    }
    const throughMessageId = requiredString(
      body.throughMessageId,
      'throughMessageId',
      1,
      200
    );
    await messaging.markRead(identity, groupId, throughMessageId);
    return { status: 204, body: null };
  }

  function revoke(identity) {
    revokeUserSession(database, identity.sessionId);
    return { status: 204, body: null };
  }

  function revokeToken(connectorToken) {
    revokeUserSessionByToken(database, connectorToken);
    return { status: 204, body: null };
  }

  return {
    environments,
    login,
    me,
    groups,
    group,
    messages,
    sendMessage,
    agentRun,
    sync,
    markRead,
    revoke,
    revokeToken,
  };
}
