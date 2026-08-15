import { PersonalApiError } from './errors.js';
import crypto from 'node:crypto';

function encodeCursor(message) {
  return Buffer.from(
    JSON.stringify({ createdAt: message.createdAt, id: message.id }),
    'utf8'
  ).toString('base64url');
}

function decodeCursor(cursor) {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!value?.createdAt || !value?.id) throw new Error('incomplete cursor');
    return { createdAt: value.createdAt, id: String(value.id) };
  } catch {
    throw new PersonalApiError('BAD_REQUEST', 'Invalid message cursor');
  }
}

function timestampValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const numeric = Number(value);
  if (Number.isFinite(numeric) && String(value).trim() !== '') return numeric;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

function positionCompare(left, right) {
  return (
    timestampValue(left.createdAt) - timestampValue(right.createdAt) ||
    String(left.id).localeCompare(String(right.id))
  );
}

function externalCreatedAt(value) {
  if (typeof value === 'number' || /^\d+$/.test(String(value))) {
    return new Date(Number(value)).toISOString();
  }
  return String(value);
}

function sortMessages(messages) {
  return [...messages].sort(
    (left, right) =>
      positionCompare(left, right)
  );
}

function presentMessage(message, members, identity) {
  const sender = members.find((member) => member.id === message.senderMemberId);
  return {
    id: message.id,
    groupId: message.groupId,
    sender: {
      id: sender?.id || message.senderMemberId,
      displayName: sender?.displayName || 'Unknown',
      kind: sender?.kind === 'agent' ? 'agent' : 'user',
    },
    content: String(message.content || ''),
    mentionMemberIds: Array.isArray(message.mentionMemberIds)
      ? [...message.mentionMemberIds]
      : [],
    createdAt: externalCreatedAt(message.createdAt),
    runIds: Array.isArray(message.runIds) ? [...message.runIds] : [],
    isOwn:
      sender?.kind === 'user' &&
      String(sender.authUserId || sender.auth_user_id || '') === String(identity?.wpUserId || ''),
  };
}

function messageDigest(groupId, content, mentionMemberIds) {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        groupId,
        content,
        mentionMemberIds: [...mentionMemberIds].sort(),
      }),
      'utf8'
    )
    .digest('hex');
}

export function createUserMessaging({ database, adapter, now = () => new Date() }) {
  async function listMessages(identity, groupId, { before, limit = 50 } = {}) {
    const pageLimit = Number(limit);
    if (!Number.isInteger(pageLimit) || pageLimit < 1 || pageLimit > 100) {
      throw new PersonalApiError('BAD_REQUEST', 'Invalid message page limit');
    }

    const state = await adapter.getAuthorizedGroup(identity, groupId);
    const members = state.members || [];
    let rawMessages;
    let hasMore;
    if (before) {
      const page = await adapter.listMessages(
        identity,
        groupId,
        decodeCursor(before),
        pageLimit
      );
      rawMessages = page.messages || [];
      hasMore = page.hasMore === true;
    } else {
      const available = state.messages || [];
      rawMessages = available.slice(-pageLimit);
      hasMore = state.messagesHasMore === true || available.length > rawMessages.length;
    }

    const sortedRaw = sortMessages(rawMessages);
    const messages = sortedRaw.map((message) => presentMessage(message, members, identity));
    return {
      messages,
      hasMore,
      previousCursor: hasMore && sortedRaw.length ? encodeCursor(sortedRaw[0]) : null,
    };
  }

  async function sendMessage(
    identity,
    groupId,
    { clientMessageId, content, mentionMemberIds = [] }
  ) {
    const groupState = await adapter.getAuthorizedGroup(identity, groupId);
    const activeMemberIds = new Set(
      (groupState.members || [])
        .filter((member) => member.isActive === true)
        .map((member) => String(member.id))
    );
    if (mentionMemberIds.some((memberId) => !activeMemberIds.has(String(memberId)))) {
      throw new PersonalApiError('BAD_REQUEST', 'Mention member is not active in this group');
    }
    const digest = messageDigest(groupId, content, mentionMemberIds);
    const currentTime = now();
    database
      .prepare('DELETE FROM message_dedup WHERE expires_at <= ?')
      .run(currentTime.toISOString());
    const existing = database
      .prepare(
        `SELECT * FROM message_dedup
         WHERE session_id = ? AND client_message_id = ?`
      )
      .get(identity.sessionId, clientMessageId);
    if (existing) {
      if (existing.group_id !== groupId || existing.content_digest !== digest) {
        throw new PersonalApiError('CONFLICT', 'Idempotency key payload conflict');
      }
      if (existing.status === 'accepted' && existing.result_json) {
        return { ...JSON.parse(existing.result_json), idempotent: true };
      }
      database
        .prepare(
          `UPDATE message_dedup SET status = 'pending', wp_message_id = NULL,
           result_json = NULL WHERE session_id = ? AND client_message_id = ?`
        )
        .run(identity.sessionId, clientMessageId);
    } else {
      database
        .prepare(
          `INSERT INTO message_dedup
           (session_id, client_message_id, group_id, content_digest, status, expires_at)
           VALUES (?, ?, ?, ?, 'pending', ?)`
        )
        .run(
          identity.sessionId,
          clientMessageId,
          groupId,
          digest,
          new Date(currentTime.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString()
        );
    }

    try {
      const upstream = await adapter.sendMessage(
        identity,
        groupId,
        content,
        mentionMemberIds
      );
      const result = {
        status: 'accepted',
        clientMessageId,
        messageId: upstream.message?.id,
        runIds: Array.isArray(upstream.runIds) ? upstream.runIds : [],
        idempotent: false,
      };
      database.prepare('DELETE FROM user_agent_runs WHERE expires_at <= ?').run(currentTime.toISOString());
      const runExpiry = new Date(
        currentTime.getTime() + 7 * 24 * 60 * 60 * 1000
      ).toISOString();
      for (const runId of result.runIds) {
        database
          .prepare(
            `INSERT INTO user_agent_runs (session_id, run_id, group_id, expires_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(session_id, run_id) DO UPDATE SET
               group_id = excluded.group_id, expires_at = excluded.expires_at`
          )
          .run(identity.sessionId, runId, groupId, runExpiry);
      }
      database
        .prepare(
          `UPDATE message_dedup SET status = 'accepted', wp_message_id = ?, result_json = ?
           WHERE session_id = ? AND client_message_id = ?`
        )
        .run(result.messageId, JSON.stringify(result), identity.sessionId, clientMessageId);
      return result;
    } catch (error) {
      database
        .prepare(
          `UPDATE message_dedup SET status = 'failed'
           WHERE session_id = ? AND client_message_id = ?`
        )
        .run(identity.sessionId, clientMessageId);
      throw error;
    }
  }

  async function getAgentRun(identity, runId) {
    const reference = database
      .prepare(
        `SELECT group_id FROM user_agent_runs
         WHERE session_id = ? AND run_id = ? AND expires_at > ?`
      )
      .get(identity.sessionId, runId, now().toISOString());
    if (!reference) throw new PersonalApiError('NOT_FOUND');
    return adapter.getAgentRun(identity, reference.group_id, runId);
  }

  function parseGroupCursor(row) {
    try {
      return row?.last_synced_cursor ? JSON.parse(row.last_synced_cursor) : null;
    } catch {
      return null;
    }
  }

  function saveGroupCursor(identity, groupId, state, notifiedMessageId = null) {
    database
      .prepare(
        `INSERT INTO session_group_cursors
         (session_id, group_id, last_synced_cursor, last_notified_message_id, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(session_id, group_id) DO UPDATE SET
           last_synced_cursor = excluded.last_synced_cursor,
           last_notified_message_id = COALESCE(excluded.last_notified_message_id, session_group_cursors.last_notified_message_id),
           updated_at = excluded.updated_at`
      )
      .run(
        identity.sessionId,
        groupId,
        JSON.stringify(state),
        notifiedMessageId,
        now().toISOString()
      );
  }

  async function sync(identity, { limit = 100 } = {}) {
    const eventLimit = Number(limit);
    if (!Number.isInteger(eventLimit) || eventLimit < 1 || eventLimit > 200) {
      throw new PersonalApiError('BAD_REQUEST', 'Invalid sync limit');
    }
    let groups = await adapter.listAuthorizedGroups(identity);
    const stateEvents = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await collectSync(identity, groups, eventLimit, stateEvents);
      } catch (error) {
        if (error?.code !== 'GROUP_FORBIDDEN' && error?.code !== 'NOT_FOUND') throw error;
        adapter.invalidatePermissionCache?.(identity);
        groups = await adapter.listAuthorizedGroups(identity);
        stateEvents.push({ type: 'permissions.changed' });
      }
    }
    return collectSync(identity, groups, eventLimit, stateEvents);
  }

  async function collectSync(identity, groups, eventLimit, stateEvents) {
    const authorizedIds = new Set(groups.map((group) => String(group.id)));
    const existingRows = database
      .prepare('SELECT * FROM session_group_cursors WHERE session_id = ?')
      .all(identity.sessionId);
    const rowByGroup = new Map(existingRows.map((row) => [String(row.group_id), row]));

    for (const row of existingRows) {
      if (authorizedIds.has(String(row.group_id))) continue;
      database
        .prepare('DELETE FROM session_group_cursors WHERE session_id = ? AND group_id = ?')
        .run(identity.sessionId, row.group_id);
      stateEvents.push({ type: 'permissions.changed' });
    }

    const candidates = [];
    const groupContexts = new Map();
    for (const group of groups) {
      const groupId = String(group.id);
      const row = rowByGroup.get(groupId);
      const previous = parseGroupCursor(row);
      const members = await adapter.listGroupMembers(identity, groupId);
      if (!previous) {
        const page = await adapter.listRecentMessages(identity, groupId, 1);
        const latest = sortMessages(page.messages || []).at(-1) || null;
        const baseline = {
          position: latest ? { createdAt: latest.createdAt, id: latest.id } : null,
          unreadCount: Math.max(0, Number(group.unreadCount) || 0),
        };
        saveGroupCursor(identity, groupId, baseline);
        groupContexts.set(groupId, { group, members, previous: baseline, candidates: [] });
        if (baseline.unreadCount > 0) {
          stateEvents.push({ type: 'group.unread', groupId, unreadCount: baseline.unreadCount });
        }
        continue;
      }
      const rawMessages = await adapter.listMessagesAfter(
        identity,
        groupId,
        previous.position,
        eventLimit
      );
      const presented = sortMessages(rawMessages).map((message) => ({
        raw: message,
        presented: presentMessage(message, members, identity),
      }));
      for (const item of presented) candidates.push({ groupId, ...item });
      groupContexts.set(groupId, { group, members, previous, candidates: presented });
      const unreadCount = Math.max(0, Number(group.unreadCount) || 0);
      if (unreadCount !== Number(previous.unreadCount || 0)) {
        stateEvents.push(
          unreadCount > 0
            ? { type: 'group.unread', groupId, unreadCount }
            : {
                type: 'group.read',
                groupId,
                throughMessageId: previous.position?.id || '',
              }
        );
      }
    }

    const delivered = candidates
      .sort((left, right) => positionCompare(left.raw, right.raw))
      .slice(0, eventLimit);
    const deliveredByGroup = new Map();
    for (const item of delivered) {
      const list = deliveredByGroup.get(item.groupId) || [];
      list.push(item);
      deliveredByGroup.set(item.groupId, list);
    }
    for (const [groupId, context] of groupContexts) {
      if (!rowByGroup.has(groupId)) continue;
      const groupDelivered = deliveredByGroup.get(groupId) || [];
      const last = groupDelivered.at(-1);
      const state = {
        position: last
          ? { createdAt: last.raw.createdAt, id: last.raw.id }
          : context.previous.position,
        unreadCount: Math.max(0, Number(context.group.unreadCount) || 0),
      };
      const notified = [...groupDelivered].reverse().find((item) => !item.presented.isOwn);
      saveGroupCursor(identity, groupId, state, notified?.presented.id || null);
    }

    return {
      nextCursor: crypto.randomBytes(18).toString('base64url'),
      events: [
        ...delivered.map((item) => ({ type: 'message.created', message: item.presented })),
        ...stateEvents,
      ],
    };
  }

  async function markRead(identity, groupId, throughMessageId) {
    await adapter.markRead(identity, groupId);
    database
      .prepare(
        `INSERT INTO session_group_cursors
         (session_id, group_id, last_read_message_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id, group_id) DO UPDATE SET
           last_read_message_id = excluded.last_read_message_id,
           updated_at = excluded.updated_at`
      )
      .run(identity.sessionId, groupId, throughMessageId, now().toISOString());
  }

  return { listMessages, sendMessage, getAgentRun, sync, markRead };
}
