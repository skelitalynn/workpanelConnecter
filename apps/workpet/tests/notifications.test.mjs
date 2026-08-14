import assert from 'node:assert/strict';
import { createNotificationCenter } from '../ui/notifications.js';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  };
}

const storage = memoryStorage();
const center = createNotificationCenter({ storage, environmentId: '8080' });
const groups = [{ id: 'group-alpha', name: 'Alpha', unreadCount: 3 }];
const messageEvent = {
  type: 'message.created',
  message: {
    id: 'notification-message-1',
    groupId: 'group-alpha',
    sender: { id: 'member-bob', displayName: 'Bob', kind: 'user' },
    content: '**重要** ' + '很长的提醒内容'.repeat(20),
    createdAt: '2026-08-15T01:00:00.000Z',
    isOwn: false,
  },
};

let reminders = center.ingest([messageEvent], groups);
assert.equal(reminders.length, 1);
assert.equal(reminders[0].groupId, 'group-alpha');
assert.equal(reminders[0].groupName, 'Alpha');
assert.equal(reminders[0].senderName, 'Bob');
assert.ok(reminders[0].summary.length <= 72);
assert.equal(reminders[0].text.includes('Alpha'), true);
assert.equal(center.ingest([messageEvent], groups).length, 0);
assert.equal(center.totalUnread(groups), 3);

assert.equal(
  center.ingest(
    [{ ...messageEvent, message: { ...messageEvent.message, id: 'own-message', isOwn: true } }],
    groups
  ).length,
  0
);
assert.equal(
  center.ingest(
    [{ ...messageEvent, notify: false, message: { ...messageEvent.message, id: 'history-message' } }],
    groups
  ).length,
  0
);

center.setPrivacyMode(true);
reminders = center.ingest(
  [{ ...messageEvent, message: { ...messageEvent.message, id: 'private-message' } }],
  groups
);
assert.equal(reminders[0].text, '有新的未读消息');
assert.equal(reminders[0].text.includes('Alpha'), false);
assert.equal(center.isPrivacyMode(), true);

console.log('WORKPET_NOTIFICATIONS_OK');
