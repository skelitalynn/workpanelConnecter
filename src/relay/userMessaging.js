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
    return { createdAt: String(value.createdAt), id: String(value.id) };
  } catch {
    throw new PersonalApiError('BAD_REQUEST', 'Invalid message cursor');
  }
}

function sortMessages(messages) {
  return [...messages].sort(
    (left, right) =>
      String(left.createdAt).localeCompare(String(right.createdAt)) ||
      String(left.id).localeCompare(String(right.id))
  );
}

function presentMessage(message, members) {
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
    createdAt: message.createdAt,
    runIds: Array.isArray(message.runIds) ? [...message.runIds] : [],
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

    const messages = sortMessages(rawMessages).map((message) =>
      presentMessage(message, members)
    );
    return {
      messages,
      hasMore,
      previousCursor: hasMore && messages.length ? encodeCursor(messages[0]) : null,
    };
  }

  async function sendMessage(
    identity,
    groupId,
    { clientMessageId, content, mentionMemberIds = [] }
  ) {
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

  return { listMessages, sendMessage };
}
