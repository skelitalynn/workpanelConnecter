function mentionQuery(text, caret) {
  const prefix = text.slice(0, caret);
  const match = /(^|\s)@([^\s@]*)$/u.exec(prefix);
  if (!match) return null;
  return {
    value: match[2],
    start: caret - match[2].length - 1,
    end: caret,
  };
}

export function createMentionComposer({ members = [] } = {}) {
  const available = members
    .filter((member) => member?.active === true && ['user', 'agent'].includes(member.kind))
    .map((member) => ({
      id: String(member.id),
      displayName: String(member.displayName || ''),
      kind: member.kind,
    }));
  let text = '';
  let caret = 0;
  let mentions = [];
  let activeIndex = 0;

  function reconcile() {
    let searchFrom = 0;
    mentions = mentions
      .sort((left, right) => left.start - right.start)
      .flatMap((mention) => {
        const start = text.indexOf(mention.token, searchFrom);
        if (start < 0) return [];
        searchFrom = start + mention.token.length;
        return [{ ...mention, start, end: searchFrom }];
      });
  }

  function update(nextText, nextCaret = String(nextText || '').length) {
    text = String(nextText || '');
    caret = Math.min(Math.max(Number(nextCaret) || 0, 0), text.length);
    reconcile();
    activeIndex = 0;
    return snapshot();
  }

  function candidates() {
    const query = mentionQuery(text, caret);
    if (!query) return [];
    const selected = new Set(mentions.map((mention) => mention.memberId));
    const needle = query.value.toLocaleLowerCase();
    return available.filter(
      (member) =>
        !selected.has(member.id) && member.displayName.toLocaleLowerCase().includes(needle)
    );
  }

  function activeCandidate() {
    const list = candidates();
    return list.length ? list[Math.min(activeIndex, list.length - 1)] : null;
  }

  function moveActive(delta) {
    const list = candidates();
    if (!list.length) return null;
    activeIndex = (activeIndex + Number(delta || 0) + list.length) % list.length;
    return activeCandidate();
  }

  function choose(memberId) {
    const query = mentionQuery(text, caret);
    const member = available.find((candidate) => candidate.id === memberId);
    if (!query || !member) throw new Error('mention candidate unavailable');
    const token = `@${member.displayName} `;
    text = `${text.slice(0, query.start)}${token}${text.slice(query.end)}`;
    const difference = token.length - (query.end - query.start);
    mentions = mentions.map((mention) =>
      mention.start >= query.end
        ? { ...mention, start: mention.start + difference, end: mention.end + difference }
        : mention
    );
    mentions.push({
      memberId: member.id,
      displayName: member.displayName,
      kind: member.kind,
      token,
      start: query.start,
      end: query.start + token.length,
    });
    mentions.sort((left, right) => left.start - right.start);
    caret = query.start + token.length;
    activeIndex = 0;
    return snapshot();
  }

  function chooseActive() {
    const member = activeCandidate();
    if (!member) throw new Error('mention candidate unavailable');
    return choose(member.id);
  }

  function removeMention(memberId) {
    const mention = mentions.find((candidate) => candidate.memberId === memberId);
    if (!mention) return snapshot();
    text = `${text.slice(0, mention.start)}${text.slice(mention.end)}`;
    mentions = mentions.filter((candidate) => candidate !== mention);
    caret = Math.min(mention.start, text.length);
    reconcile();
    return snapshot();
  }

  function snapshot() {
    return {
      text,
      caret,
      mentions: mentions.map((mention) => ({
        memberId: mention.memberId,
        displayName: mention.displayName,
        kind: mention.kind,
      })),
      mentionMemberIds: mentions.map((mention) => mention.memberId),
    };
  }

  function serialize() {
    return { content: text, mentionMemberIds: mentions.map((mention) => mention.memberId) };
  }

  return {
    update,
    candidates,
    activeCandidate,
    moveActive,
    choose,
    chooseActive,
    removeMention,
    snapshot,
    serialize,
  };
}
