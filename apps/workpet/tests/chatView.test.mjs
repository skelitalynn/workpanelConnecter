import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createMarkdownRenderer } from '../ui/markdown.js';
import { renderChatMessages } from '../ui/chatView.js';

const dom = new JSDOM('<!doctype html><body><div id="messages"></div></body>');
const container = dom.window.document.getElementById('messages');
const retried = [];
const markdown = createMarkdownRenderer({ window: dom.window });

renderChatMessages({
  document: dom.window.document,
  container,
  markdown,
  currentMemberId: 'member-alice',
  messages: [
    {
      id: 'message-1',
      sender: { id: 'member-bob', displayName: 'Bob' },
      content: '**hello** [docs](https://example.com)',
      createdAt: '2026-08-15T01:02:03.000Z',
    },
    {
      id: 'local:client-message-failed-0001',
      clientMessageId: 'client-message-failed-0001',
      content: 'keep this draft',
      sendStatus: 'failed',
      error: 'offline',
      createdAt: '2026-08-15T01:03:03.000Z',
    },
  ],
  onRetry: (clientMessageId) => retried.push(clientMessageId),
});

assert.equal(container.querySelector('.msg.theirs strong')?.textContent, 'hello');
assert.equal(container.querySelector('.msg.theirs .sender')?.textContent, 'Bob');
assert.equal(container.querySelector('.msg.failed')?.textContent.includes('keep this draft'), true);
const retryButton = container.querySelector('[data-retry-message-id]');
assert.equal(retryButton?.dataset.retryMessageId, 'client-message-failed-0001');
retryButton.click();
assert.deepEqual(retried, ['client-message-failed-0001']);

console.log('WORKPET_CHAT_VIEW_OK');
