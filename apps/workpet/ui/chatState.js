export function createChatState({
  storage = globalThis.localStorage,
  environmentId,
  now = () => new Date(),
}) {
  if (!['8080', '8081'].includes(environmentId)) throw new Error('invalid environment');
  const lastGroupKey = `workpet.lastGroup.${environmentId}`;
  const syncCursorKey = `workpet.syncCursor.${environmentId}`;
  let groups = [];
  let selectedGroupId = storage.getItem(lastGroupKey);
  let currentSyncCursor = storage.getItem(syncCursorKey);
  const messagesByGroup = new Map();
  const pagesByGroup = new Map();
  const draftsByGroup = new Map();
  const lastReadByGroup = new Map();

  function snapshot() {
    return { groups: groups.map((group) => ({ ...group })), selectedGroupId };
  }

  function persistSelection() {
    if (selectedGroupId) storage.setItem(lastGroupKey, selectedGroupId);
    else storage.removeItem(lastGroupKey);
  }

  function updateGroups(nextGroups) {
    groups = Array.isArray(nextGroups) ? nextGroups.map((group) => ({ ...group })) : [];
    if (!groups.some((group) => group.id === selectedGroupId)) {
      selectedGroupId = groups[0]?.id || null;
      persistSelection();
    }
    return snapshot();
  }

  function selectGroup(groupId) {
    if (!groups.some((group) => group.id === groupId)) {
      throw new Error('group is not authorized');
    }
    selectedGroupId = groupId;
    persistSelection();
    return snapshot();
  }

  function mergeMessages(groupId, incoming, page = {}) {
    const current = messagesByGroup.get(groupId) || new Map();
    for (const message of incoming || []) {
      if (message?.id && !current.has(message.id)) current.set(message.id, { ...message });
    }
    messagesByGroup.set(groupId, current);
    pagesByGroup.set(groupId, {
      previousCursor: page.previousCursor ?? null,
      hasMore: page.hasMore === true,
    });
    return messagesFor(groupId);
  }

  function messagesFor(groupId) {
    return [...(messagesByGroup.get(groupId)?.values() || [])]
      .sort(
        (left, right) =>
          String(left.createdAt || '').localeCompare(String(right.createdAt || '')) ||
          String(left.id).localeCompare(String(right.id))
      )
      .map((message) => ({ ...message }));
  }

  function pageFor(groupId) {
    return { ...(pagesByGroup.get(groupId) || { previousCursor: null, hasMore: false }) };
  }

  function setDraft(groupId, value) {
    draftsByGroup.set(groupId, String(value || ''));
  }

  function draftFor(groupId) {
    return draftsByGroup.get(groupId) || '';
  }

  function beginSend(groupId, outgoing) {
    const request = {
      clientMessageId: String(outgoing.clientMessageId),
      content: String(outgoing.content),
      mentionMemberIds: [...(outgoing.mentionMemberIds || [])],
    };
    const current = messagesByGroup.get(groupId) || new Map();
    current.set(`local:${request.clientMessageId}`, {
      id: `local:${request.clientMessageId}`,
      groupId,
      ...request,
      createdAt: now().toISOString(),
      sendStatus: 'sending',
    });
    messagesByGroup.set(groupId, current);
    return { ...request, mentionMemberIds: [...request.mentionMemberIds] };
  }

  function outgoingMessage(groupId, clientMessageId) {
    return messagesByGroup.get(groupId)?.get(`local:${clientMessageId}`) || null;
  }

  function markSendFailed(groupId, clientMessageId, error) {
    const message = outgoingMessage(groupId, clientMessageId);
    if (!message) throw new Error('outgoing message not found');
    message.sendStatus = 'failed';
    message.error = String(error || 'send failed');
  }

  function markSendAccepted(groupId, clientMessageId, result) {
    const current = messagesByGroup.get(groupId);
    const localId = `local:${clientMessageId}`;
    const message = current?.get(localId);
    if (!message) throw new Error('outgoing message not found');
    const messageId = String(result?.messageId || '');
    if (!messageId) throw new Error('authoritative message id required');
    current.delete(localId);
    current.set(messageId, {
      ...message,
      id: messageId,
      sendStatus: 'accepted',
      runIds: [...(result.runIds || [])],
    });
  }

  function retryFailed(groupId, clientMessageId) {
    const message = outgoingMessage(groupId, clientMessageId);
    if (!message || message.sendStatus !== 'failed') {
      throw new Error('failed message not found');
    }
    message.sendStatus = 'sending';
    delete message.error;
    return {
      clientMessageId: message.clientMessageId,
      content: message.content,
      mentionMemberIds: [...message.mentionMemberIds],
    };
  }

  function applySync(events, nextCursor) {
    for (const event of events || []) {
      if (event?.type === 'message.created' && event.message?.id && event.message?.groupId) {
        const current = messagesByGroup.get(event.message.groupId) || new Map();
        if (!current.has(event.message.id)) current.set(event.message.id, { ...event.message });
        messagesByGroup.set(event.message.groupId, current);
      } else if (event?.type === 'group.unread') {
        groups = groups.map((group) =>
          group.id === event.groupId
            ? { ...group, unreadCount: Math.max(0, Number(event.unreadCount) || 0) }
            : group
        );
      } else if (event?.type === 'group.read') {
        groups = groups.map((group) =>
          group.id === event.groupId ? { ...group, unreadCount: 0 } : group
        );
        lastReadByGroup.set(event.groupId, event.throughMessageId || null);
      }
    }
    if (nextCursor) {
      currentSyncCursor = String(nextCursor);
      storage.setItem(syncCursorKey, currentSyncCursor);
    }
    return snapshot();
  }

  function syncCursor() {
    return currentSyncCursor;
  }

  function totalUnread() {
    return groups.reduce((total, group) => total + Math.max(0, Number(group.unreadCount) || 0), 0);
  }

  function lastReadMessageId(groupId) {
    return lastReadByGroup.get(groupId) || null;
  }

  return {
    snapshot,
    updateGroups,
    selectGroup,
    mergeMessages,
    messagesFor,
    pageFor,
    setDraft,
    draftFor,
    beginSend,
    markSendFailed,
    markSendAccepted,
    retryFailed,
    applySync,
    syncCursor,
    totalUnread,
    lastReadMessageId,
  };
}
