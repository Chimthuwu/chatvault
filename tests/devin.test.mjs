import test from 'node:test';
import assert from 'node:assert/strict';
import { devinSessionId, platformForHost, collectImageUrls, renderMarkdown, renderHtml, toConversation } from '../site/core.js';
import { readDevinRows, collectDevinRows } from '../site/extract-browser.js';
import { validateShareUrl, UrlError } from '../src/worker/security.js';
import { makePdf } from '../site/archive.js';

// Synthetic DOM fixture based on the observed Devin transcript markers. No user
// project content is included, and no browser/account/network is needed for tests.
class Element {
  constructor(tag, attrs = {}, children = []) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.attrs = { ...attrs };
    this.childNodes = children.map(c => typeof c === 'string' ? { nodeType: 3, textContent: c } : c);
    this.childNodes.forEach(c => { c.parentElement = this; });
  }
  get children() { return this.childNodes.filter(c => c.nodeType === 1); }
  get textContent() { return this.childNodes.map(c => c.textContent).join(''); }
  set textContent(text) { this.childNodes = [{ nodeType: 3, textContent: text, parentElement: this }]; }
  get className() { return this.getAttribute('class') || ''; }
  get src() { return this.getAttribute('src') || ''; }
  get alt() { return this.getAttribute('alt') || ''; }
  get href() { return this.getAttribute('href') || ''; }
  getAttribute(attr) { return this.attrs[attr] ?? null; }
  setAttribute(attr, value) { this.attrs[attr] = value; }
  removeAttribute(attr) { delete this.attrs[attr]; }
  matches(selector) {
    return selector.split(',').some(s => {
      s = s.trim();
      if (s.startsWith('.')) return this.className.split(' ').includes(s.slice(1));
      const m = s.match(/^([a-z]+)?(?:\[([\w-]+)(?:="([^"]*)")?\])?$/);
      if (!m) return false;
      return (!m[1] || this.tagName === m[1].toUpperCase()) &&
        (!m[2] || (m[3] === undefined ? this.getAttribute(m[2]) !== null : this.getAttribute(m[2]) === m[3]));
    });
  }
  querySelectorAll(selector) {
    return this.children.flatMap(c => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  cloneNode() { return new Element(this.tagName, this.attrs, this.childNodes.map(c => c.nodeType === 3 ? c.textContent : c.cloneNode())); }
  remove() { this.parentElement.childNodes = this.parentElement.childNodes.filter(c => c !== this); }
  replaceWith(other) {
    const parent = this.parentElement;
    parent.childNodes[parent.childNodes.indexOf(this)] = other;
    other.parentElement = parent;
  }
}

const el = (tag, attrs, ...children) => new Element(tag, attrs, children);
const imageUrl = 'https://app.devin.ai/example-screenshot.png';
const row = (id, time, ...children) => el('div', {
  'data-transcript-row-key': id, 'data-timestamp': String(time)
}, ...children);
const message = (id, time, author, ...children) => row(id, time,
  el('div', { 'data-testid': author === 'user' ? 'transcript-user-message' : 'transcript-agent-message' },
    el('div', { 'data-message-author': author }, ...children)));
const rows = [
  message('user:1', 1700000000000, 'user', el('p', {}, 'Please inspect the code.')),
  row('tool:onboarding', 1700000000500, el('p', {}, 'Onboarding tip (not a message)')),
  message('agent_message:1', 1700000001000, 'devin', el('p', {}, 'I will check it.')),
  row('work_group:1', 1700000001500, el('button', {}, 'Worked for 5s')),
  row('tool:1', 1700000002000, el('div', { 'data-testid': 'transcript-worklog-row' }, 'Ran tests')),
  message('user:2', 1700000003000, 'user', el('p', {}, 'Please inspect the code.')),
  message('agent_message:2', 1700000004000, 'devin',
    el('p', {}, 'Here are the results.'),
    el('pre', {}, el('code', { class: 'language-js' }, 'const ok = true;')),
    el('button', {}, el('img', { src: imageUrl, alt: 'Screenshot' })),
    el('img', { src: 'https://app.devin.ai/avatar.png', class: 'avatar' }),
    el('button', {}, 'report.md'),
    el('div', { 'data-quote-exclude': 'true' }, 'Copy / Download controls'),
    el('a', { href: '/sessions/abcd/tab/attachment%3Areport.md' }, 'View report'))
];
const root = {
  baseURI: 'https://app.devin.ai/sessions/abcd',
  querySelectorAll: () => [],
  createElement: tag => el(tag, {})
};

test('Devin routes are browser-only, scoped to an exact session and never fetched by the Worker', () => {
  assert.equal(platformForHost('app.devin.ai').id, 'devin');
  assert.equal(devinSessionId(new URL('https://app.devin.ai/sessions/abcd')), 'abcd');
  assert.equal(devinSessionId(new URL('https://app.devin.ai/sessions/abcd/tab/attachment%3Areport.md')), 'abcd');
  for (const bad of ['https://app.devin.ai/', 'https://app.devin.ai/org/foo', 'https://app.devin.ai/share/abcd',
    'https://app.devin.ai.evil.test/sessions/abcd', 'http://app.devin.ai/sessions/abcd',
    'https://app.devin.ai:8443/sessions/abcd', 'https://user@app.devin.ai/sessions/abcd',
    'https://app.devin.ai/sessions/abc%2Fdef']) {
    assert.equal(devinSessionId(new URL(bad)), null, bad);
  }
  for (const url of ['https://app.devin.ai/sessions/abcd', 'https://app.devin.ai/share/abcd']) {
    assert.throws(() => validateShareUrl(url), UrlError);
  }
});

test('Devin rows retain explicit authors, timestamps, code, attachments and image references without UI chrome', async () => {
  const transcript = el('div', {}, ...rows);
  const messages = readDevinRows(transcript, root);
  assert.deepEqual(messages.map(m => m.role), ['user', 'assistant', 'tool', 'tool', 'user', 'assistant']);
  assert.equal(messages[0].timestamp, '2023-11-14T22:13:20.000Z');
  const conv = toConversation({ title: 'Example project', messages, platform: 'devin' });
  const markdown = renderMarkdown(conv);
  assert.match(markdown, /Worked for 5s/);
  assert.match(markdown, /Ran tests/);
  assert.match(markdown, /const ok = true;/);
  assert.match(markdown, /\[Attachment: report\.md\]/);
  assert.match(markdown, /https:\/\/app\.devin\.ai\/sessions\/abcd\/tab\/attachment%3Areport\.md/);
  assert.doesNotMatch(markdown, /Onboarding tip|Copy \/ Download controls|avatar\.png/);
  assert.deepEqual(collectImageUrls(conv), [imageUrl]);
  assert.match(renderHtml(conv, { images: new Map([[imageUrl, { dataUrl: 'data:image/png;base64,AAAA' }]]) }), /<img src="data:image\/png;base64,AAAA"/);
  const pdf = makePdf(conv, { images: new Map([[imageUrl, { jpeg: Uint8Array.of(255, 216, 255, 217), width: 80, height: 80 }]]) });
  assert.match(Buffer.from(await pdf.arrayBuffer()).toString('latin1'), /\/Subtype \/Image/);
});

test('Devin virtualized history scan collects overlapping rows, preserves identical prompts and restores scroll', async () => {
  const viewport = {
    scrollTop: 400, scrollHeight: 700, clientHeight: 200,
    querySelectorAll() {
      const first = Math.floor(this.scrollTop / 100);
      return rows.slice(first, first + 3);
    },
    querySelector() { return this.querySelectorAll()[0]; }
  };
  const result = await collectDevinRows(viewport, root, { wait: async () => {} });
  assert.equal(result.complete, true);
  assert.equal(viewport.scrollTop, 400);
  assert.deepEqual(result.messages.map(m => m.id), ['user:1', 'agent_message:1', 'work_group:1', 'tool:1', 'user:2', 'agent_message:2']);
  assert.equal(result.messages.filter(m => m.role === 'user').length, 2);
  const partial = await collectDevinRows(viewport, root, { wait: async () => {}, maxSteps: 1 });
  assert.equal(partial.complete, false);
  assert.equal(viewport.scrollTop, 400);
});
