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

console.log('WORKPET_CHAT_STATE_OK');
