function messageKind(message, currentMemberId) {
  if (message.clientMessageId || message.sender?.id === currentMemberId) return 'mine';
  return 'theirs';
}

function displayTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function renderChatMessages({
  document,
  container,
  messages,
  markdown,
  currentMemberId,
  onRetry,
}) {
  container.replaceChildren();
  for (const message of messages || []) {
    const item = document.createElement('article');
    item.className = `msg ${messageKind(message, currentMemberId)}`;
    if (message.sendStatus) item.classList.add(message.sendStatus);

    const sender = document.createElement('span');
    sender.className = 'sender';
    sender.textContent = message.sender?.displayName || (message.clientMessageId ? '我' : '未知成员');
    item.appendChild(sender);

    const content = document.createElement('div');
    content.className = 'message-content';
    content.innerHTML = markdown.render(message.content || '');
    item.appendChild(content);

    const meta = document.createElement('span');
    meta.className = 'meta';
    const status = message.sendStatus === 'sending'
      ? '发送中…'
      : message.sendStatus === 'failed'
        ? `发送失败${message.error ? `：${message.error}` : ''}`
        : '';
    meta.textContent = [displayTime(message.createdAt), status].filter(Boolean).join(' · ');
    item.appendChild(meta);

    if (message.sendStatus === 'failed' && message.clientMessageId) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'retry-btn';
      retry.dataset.retryMessageId = message.clientMessageId;
      retry.textContent = '重试';
      retry.addEventListener('click', () => onRetry?.(message.clientMessageId));
      item.appendChild(retry);
    }
    container.appendChild(item);
  }
}
