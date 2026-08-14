import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  createMarkdownRenderer,
  handleMarkdownLinkClick,
  summarizeForBubble,
} from '../ui/markdown.js';

const dom = new JSDOM('<!doctype html><body></body>');
const renderer = createMarkdownRenderer({ window: dom.window });

const formatted = renderer.render(
  '**bold**\n\n```js\nconst value = 1;\n```\n\n[site](https://example.com/docs)'
);
const formattedRoot = dom.window.document.createElement('div');
formattedRoot.innerHTML = formatted;
assert.equal(formattedRoot.querySelector('strong')?.textContent, 'bold');
assert.equal(formattedRoot.querySelector('pre code')?.textContent.includes('const value'), true);
assert.equal(formattedRoot.querySelector('a')?.getAttribute('href'), 'https://example.com/docs');

const hostile = renderer.render(
  '<strong onclick="alert(1)">raw html</strong><img src=x onerror="alert(2)">\n\n' +
    '[bad](javascript:alert(3)) [ftp](ftp://example.com/file)'
);
const hostileRoot = dom.window.document.createElement('div');
hostileRoot.innerHTML = hostile;
assert.equal(hostileRoot.querySelector('img'), null);
assert.equal(hostileRoot.querySelector('[onclick],[onerror]'), null);
assert.equal(hostileRoot.querySelectorAll('a[href]').length, 0);
assert.ok(hostileRoot.textContent.includes('raw html'));

let opened = null;
let prevented = false;
const anchor = formattedRoot.querySelector('a');
const handled = handleMarkdownLinkClick(
  {
    target: anchor,
    preventDefault() {
      prevented = true;
    },
  },
  (url) => {
    opened = url;
  }
);
assert.equal(handled, true);
assert.equal(prevented, true);
assert.equal(opened, 'https://example.com/docs');

const summary = summarizeForBubble(
  '**群消息** ' + '很长的安全摘要'.repeat(20),
  72
);
assert.ok(summary.length <= 72);
assert.equal(summary.endsWith('…'), true);
assert.equal(summary.includes('**'), false);

console.log('WORKPET_MARKDOWN_OK');
