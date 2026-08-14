import createDOMPurify from 'dompurify';
import { Marked } from 'marked';

const ALLOWED_TAGS = [
  'p',
  'br',
  'strong',
  'em',
  'del',
  'code',
  'pre',
  'blockquote',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'hr',
  'a',
];

function escapeHtml(value) {
  return String(value || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function tokenText(token) {
  if (typeof token === 'string') return token;
  return token?.raw || token?.text || '';
}

function safeExternalUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export function createMarkdownRenderer({ window }) {
  if (!window?.document) throw new Error('DOM window is required for Markdown rendering');
  const purify = createDOMPurify(window);
  const parser = new Marked({
    gfm: true,
    breaks: true,
    renderer: {
      html(token) {
        return escapeHtml(tokenText(token));
      },
      image(token) {
        return escapeHtml(token?.text || '');
      },
    },
  });

  function render(markdown) {
    const parsed = parser.parse(String(markdown || ''));
    const fragment = purify.sanitize(parsed, {
      ALLOWED_TAGS,
      ALLOWED_ATTR: ['href', 'title'],
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
      RETURN_DOM_FRAGMENT: true,
    });
    for (const anchor of fragment.querySelectorAll('a')) {
      const safe = safeExternalUrl(anchor.getAttribute('href'));
      if (safe) anchor.setAttribute('href', safe);
      else anchor.removeAttribute('href');
    }
    const container = window.document.createElement('div');
    container.append(fragment);
    return container.innerHTML;
  }

  return { render };
}

export function handleMarkdownLinkClick(event, openExternal) {
  const anchor = event?.target?.closest?.('a[href]');
  if (!anchor) return false;
  const safe = safeExternalUrl(anchor.getAttribute('href'));
  if (!safe) return false;
  event.preventDefault();
  openExternal(safe);
  return true;
}

export function summarizeForBubble(markdown, maxLength = 72) {
  const text = String(markdown || '')
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[*_~`>#-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const limit = Math.max(1, Number(maxLength) || 72);
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}
