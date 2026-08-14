export function createChatState({ storage = globalThis.localStorage, environmentId }) {
  if (!['8080', '8081'].includes(environmentId)) throw new Error('invalid environment');
  const lastGroupKey = `workpet.lastGroup.${environmentId}`;
  let groups = [];
  let selectedGroupId = storage.getItem(lastGroupKey);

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

  return { snapshot, updateGroups, selectGroup };
}
