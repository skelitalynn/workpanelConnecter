import { summarizeForBubble } from './markdown.js';

export function createNotificationCenter({ storage = globalThis.localStorage, environmentId }) {
  const privacyKey = `workpet.privacyMode.${environmentId}`;
  const notifiedKey = `workpet.notifiedMessages.${environmentId}`;
  let privacyMode = storage.getItem(privacyKey) === 'true';
  let notified = [];
  try {
    const stored = JSON.parse(storage.getItem(notifiedKey) || '[]');
    notified = Array.isArray(stored) ? stored.map(String).slice(-200) : [];
  } catch {
    notified = [];
  }
  const notifiedIds = new Set(notified);

  function persistNotified() {
    notified = [...notifiedIds].slice(-200);
    storage.setItem(notifiedKey, JSON.stringify(notified));
  }

  function ingest(events, groups) {
    const byId = new Map((groups || []).map((group) => [String(group.id), group]));
    const reminders = [];
    let changed = false;
    for (const event of events || []) {
      if (event?.type !== 'message.created' || !event.message?.id) continue;
      const messageId = String(event.message.id);
      if (notifiedIds.has(messageId)) continue;
      notifiedIds.add(messageId);
      changed = true;
      if (event.notify === false || event.message.isOwn === true) continue;
      const group = byId.get(String(event.message.groupId));
      const summary = summarizeForBubble(event.message.content, 72);
      const groupName = group?.name || 'WorkPanel 群聊';
      const senderName = event.message.sender?.displayName || '群成员';
      reminders.push({
        groupId: String(event.message.groupId),
        messageId,
        groupName,
        senderName,
        summary,
        text: privacyMode ? '有新的未读消息' : `${groupName}\n${senderName}\n${summary}`,
      });
    }
    if (changed) persistNotified();
    return reminders;
  }

  function setPrivacyMode(value) {
    privacyMode = value === true;
    storage.setItem(privacyKey, String(privacyMode));
  }

  function isPrivacyMode() {
    return privacyMode;
  }

  function totalUnread(groups) {
    return (groups || []).reduce(
      (total, group) => total + Math.max(0, Number(group.unreadCount) || 0),
      0
    );
  }

  return { ingest, setPrivacyMode, isPrivacyMode, totalUnread };
}
