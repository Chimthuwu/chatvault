import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanChatMarkup, parseImport, renderMarkdown, renderHtml, separateInternalChatMessages } from '../site/core.js';
import { normalizeChatMessages } from '../site/extract-browser.js';
import { extractConversation } from '../src/worker/extract.js';

// Synthetic records in the ChatGPT backend shape.
const record = (id, role, text, extra = {}) =>
  ({ id, author: { role }, content: { content_type: 'text', parts: [text] }, ...extra });

const marker = 'fileciteturn0file0';
const traffic = [
  record('1', 'user', 'Please review <badge>this</badge> file'),
  record('2', 'assistant', '{"query":"SECRET_CALL"}', { recipient: 'file_search.msearch' }),
  record('3', 'tool', 'SECRET_RESULT ... (truncated) ' + marker),
  record('4', 'assistant', '<badge color="danger">High priority</badge>\n\nDone. ' + marker + ' <Cite refs={["a","b"]} />\n\n<MemoryCite />', { recipient: 'all' })
];
const mappingOf = messages => ({
  title: 'Synthetic',
  mapping: Object.fromEntries(messages.map((message, i) => [message.id, { message, parent: messages[i - 1]?.id || null }])),
  current_node: messages.at(-1).id
});

test('markup cleanup keeps badge text and leaves code untouched', () => {
  const code = 'Use `<badge>x</badge>` and `<MemoryCite />`.\n\n````md\n<Cite refs={[]} />\n```\n<badge>y</badge>\n````';
  assert.equal(cleanChatMarkup(code), code);
  assert.equal(cleanChatMarkup('<badge color="a">DONE</badge> ok ' + marker + ' <MemoryCite />'), 'DONE ok');
  assert.equal(cleanChatMarkup('<box>keep</box>'), '<box>keep</box>');
});

test('ChatGPT JSON import hides tool traffic and keeps it as an internal record', () => {
  const conv = parseImport(JSON.stringify(mappingOf(traffic)));
  assert.deepEqual(conv.messages.map(m => m.role), ['user', 'assistant']);
  for (const output of [renderMarkdown(conv), renderHtml(conv)]) {
    assert.doesNotMatch(output, /SECRET_|filecite|MemoryCite|Cite refs/);
    assert.match(output, /High priority/);
    assert.match(output, /left out of readable exports: 2/);
  }
  assert.match(conv.messages[0].content[0].text, /<badge>this<\/badge>/, 'user text is never rewritten');
  assert.deepEqual(conv.internalMessages.map(m => m.id), ['2', '3']);
  assert.match(conv.messages[1].metadata.originalText, /<badge color="danger">/);
});

test('warns only when the conversation ends on tool activity', () => {
  const warned = conv => conv.metadata.warnings.some(w => /no final reply/.test(w));
  assert.equal(warned(parseImport(JSON.stringify(mappingOf(traffic)))), false);
  assert.equal(warned(parseImport(JSON.stringify(mappingOf(traffic.slice(0, 3))))), true);
});

test('keeps tool-made images, Canvas documents, and hides system messages', () => {
  const image = { id: 'img', author: { role: 'tool' }, content: { content_type: 'multimodal_text', parts: [{ content_type: 'image_asset_pointer', asset_pointer: 'file-service://x' }] } };
  const records = [
    record('s', 'system', 'SECRET_SYSTEM'),
    record('h', 'tool', 'SECRET_HIDDEN', { metadata: { is_visually_hidden_from_conversation: true } }),
    record('u', 'user', 'draw it'),
    record('c', 'assistant', 'canvas document body', { recipient: 'canmore.create_textdoc' }),
    image
  ];
  const split = separateInternalChatMessages(records);
  assert.deepEqual(normalizeChatMessages(split.visible).map(m => m.id), ['u', 'c', 'img']);
  assert.deepEqual(split.internal.map(m => m.id), ['s']);
  assert.deepEqual(split.warnings.filter(w => /no final reply/.test(w)), []);
  assert.doesNotMatch(JSON.stringify(split), /SECRET_HIDDEN/);
});

test('plain role/content imports are not filtered', () => {
  const conv = parseImport(JSON.stringify([
    { role: 'tool', content: 'plain tool output' },
    { role: 'assistant', content: '<badge>as written</badge>' }
  ]));
  assert.deepEqual(conv.messages.map(m => m.role), ['tool', 'assistant']);
  assert.match(renderMarkdown(conv), /<badge>as written<\/badge>/);
});

test('browser extraction cleans assistant text only', () => {
  const [user, assistant] = normalizeChatMessages([traffic[0], traffic[3]]);
  assert.match(user.content[0].text, /<badge>this<\/badge>/);
  assert.equal(assistant.content[0].text, 'High priority\n\nDone.');
  assert.match(assistant.metadata.originalText, /MemoryCite/);
});

test('share-page extraction applies the same filter', () => {
  const html = `<html><script id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: mappingOf(traffic) } })}</script></html>`;
  const conv = extractConversation(html, 'https://chatgpt.com/share/synthetic', 'chatgpt');
  assert.deepEqual(conv.messages.map(m => m.role), ['user', 'assistant']);
  assert.doesNotMatch(renderMarkdown(conv), /SECRET_|MemoryCite/);
  assert.equal(conv.internalMessages.length, 2);
});
