import assert from 'node:assert/strict';
import { createChatState } from '../ui/chatState.js';

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

const groups = [
  { id: 'group-alpha', name: 'Alpha' },
  { id: 'group-shared', name: 'Shared' },
];

const fresh = createChatState({ storage: memoryStorage(), environmentId: '8080' });
assert.equal(fresh.updateGroups(groups).selectedGroupId, 'group-alpha');
fresh.selectGroup('group-shared');
assert.equal(fresh.snapshot().selectedGroupId, 'group-shared');

const persistedStorage = memoryStorage({ 'workpet.lastGroup.8080': 'group-shared' });
const restored = createChatState({ storage: persistedStorage, environmentId: '8080' });
assert.equal(restored.updateGroups(groups).selectedGroupId, 'group-shared');

const afterRevocation = restored.updateGroups([{ id: 'group-alpha', name: 'Alpha' }]);
assert.equal(afterRevocation.selectedGroupId, 'group-alpha');
assert.equal(persistedStorage.getItem('workpet.lastGroup.8080'), 'group-alpha');

const noGroups = restored.updateGroups([]);
assert.equal(noGroups.selectedGroupId, null);
assert.equal(persistedStorage.getItem('workpet.lastGroup.8080'), null);
assert.throws(() => restored.selectGroup('group-forbidden'), /not authorized/);

const historyState = createChatState({ storage: memoryStorage(), environmentId: '8080' });
historyState.updateGroups(groups);
historyState.mergeMessages(
  'group-alpha',
  [
    { id: 'message-03', createdAt: '2026-01-01T00:03:00.000Z', content: 'three' },
    { id: 'message-04', createdAt: '2026-01-01T00:04:00.000Z', content: 'four' },
  ],
  { previousCursor: 'cursor-03', hasMore: true }
);
historyState.mergeMessages(
  'group-alpha',
  [
    { id: 'message-01', createdAt: '2026-01-01T00:01:00.000Z', content: 'one' },
    { id: 'message-03', createdAt: '2026-01-01T00:03:00.000Z', content: 'three duplicate' },
    { id: 'message-02', createdAt: '2026-01-01T00:02:00.000Z', content: 'two' },
  ],
  { previousCursor: null, hasMore: false }
);
assert.deepEqual(
  historyState.messagesFor('group-alpha').map((message) => message.id),
  ['message-01', 'message-02', 'message-03', 'message-04']
);
assert.equal(historyState.messagesFor('group-alpha')[2].content, 'three');
assert.deepEqual(historyState.pageFor('group-alpha'), {
  previousCursor: null,
  hasMore: false,
});

historyState.setDraft('group-alpha', 'Draft survives offline failure');
const outgoing = historyState.beginSend('group-alpha', {
  clientMessageId: 'client-message-offline-0001',
  content: historyState.draftFor('group-alpha'),
  mentionMemberIds: [],
});
assert.equal(outgoing.clientMessageId, 'client-message-offline-0001');
historyState.markSendFailed(
  'group-alpha',
  'client-message-offline-0001',
  'network unavailable'
);
assert.equal(historyState.draftFor('group-alpha'), 'Draft survives offline failure');
assert.equal(
  historyState.messagesFor('group-alpha').find(
    (message) => message.clientMessageId === 'client-message-offline-0001'
  ).sendStatus,
  'failed'
);
const retry = historyState.retryFailed('group-alpha', 'client-message-offline-0001');
assert.deepEqual(retry, {
  clientMessageId: 'client-message-offline-0001',
  content: 'Draft survives offline failure',
  mentionMemberIds: [],
});
assert.equal(
  historyState.messagesFor('group-alpha').find(
    (message) => message.clientMessageId === 'client-message-offline-0001'
  ).sendStatus,
  'sending'
);

historyState.markSendAccepted('group-alpha', 'client-message-offline-0001', {
  messageId: 'message-authoritative-0001',
  runIds: [],
});
const accepted = historyState
  .messagesFor('group-alpha')
  .find((message) => message.id === 'message-authoritative-0001');
assert.equal(accepted.content, 'Draft survives offline failure');
assert.equal(accepted.sendStatus, 'accepted');
assert.equal(
  historyState.messagesFor('group-alpha').some(
    (message) => message.id === 'local:client-message-offline-0001'
  ),
  false
);

const syncStorage = memoryStorage();
const synced = createChatState({ storage: syncStorage, environmentId: '8080' });
synced.updateGroups([
  { id: 'group-alpha', name: 'Alpha', unreadCount: 0 },
  { id: 'group-shared', name: 'Shared', unreadCount: 1 },
]);
synced.applySync(
  [
    {
      type: 'message.created',
      message: {
        id: 'message-synced-1',
        groupId: 'group-shared',
        content: 'arrived while collapsed',
        createdAt: '2026-01-01T00:05:00.000Z',
      },
    },
    { type: 'group.unread', groupId: 'group-shared', unreadCount: 2 },
  ],
  'opaque-sync-cursor-1'
);
synced.applySync(
  [
    {
      type: 'message.created',
      message: {
        id: 'message-synced-1',
        groupId: 'group-shared',
        content: 'duplicate event',
        createdAt: '2026-01-01T00:05:00.000Z',
      },
    },
  ],
  'opaque-sync-cursor-2'
);
assert.equal(synced.messagesFor('group-shared').length, 1);
assert.equal(synced.snapshot().groups.find((group) => group.id === 'group-shared').unreadCount, 2);
assert.equal(synced.totalUnread(), 2);
assert.equal(synced.syncCursor(), 'opaque-sync-cursor-2');
assert.equal(syncStorage.getItem('workpet.syncCursor.8080'), 'opaque-sync-cursor-2');

synced.applySync(
  [{ type: 'group.read', groupId: 'group-shared', throughMessageId: 'message-synced-1' }],
  'opaque-sync-cursor-3'
);
assert.equal(synced.totalUnread(), 0);
assert.equal(synced.lastReadMessageId('group-shared'), 'message-synced-1');

console.log('WORKPET_CHAT_STATE_OK');
