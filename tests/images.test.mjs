import test from 'node:test';
import assert from 'node:assert/strict';
import { splitImages, collectImageUrls, renderHtml, renderMarkdown, toConversation } from '../site/core.js';
import { makePdf } from '../site/archive.js';
import { normalizeChatMessages } from '../site/extract-browser.js';
import { sniffImage } from '../site/images.js';

const chat = text => toConversation({ title: 'Pictures', messages: [{ role: 'user', content: text }] });

test('images are found in message text but not inside code', () => {
  const text = 'a ![cat](https://x.test/c.png) `![no](https://x.test/inline)`\n```\n![no](https://x.test/fenced)\n```';
  assert.deepEqual(collectImageUrls(chat(text)), ['https://x.test/c.png']);
  assert.equal(splitImages(text).filter(s => s.type === 'image').length, 1);
});

test('ChatGPT stored images are kept as references', () => {
  const [message] = normalizeChatMessages([{ id: '1', author: { role: 'user' },
    content: { parts: [{ content_type: 'image_asset_pointer', asset_pointer: 'sediment://file_1' }] } }]);
  assert.equal(message.content[0].text, '![Image](sediment://file_1)');
});

test('HTML embeds loaded images and Markdown drops unreadable URLs', () => {
  const conv = chat('![shot](blob:https://x.test/1)');
  const images = new Map([['blob:https://x.test/1', { dataUrl: 'data:image/png;base64,AAAA' }]]);
  assert.match(renderHtml(conv, { images }), /<img src="data:image\/png;base64,AAAA" alt="shot">/);
  assert.match(renderHtml(conv), /\[Image: shot \(not available\)\]/);
  assert.match(renderMarkdown(conv), /\[Image: shot\]/);
  assert.match(renderMarkdown(conv, { imagePaths: new Map([['blob:https://x.test/1', 'images/a.png']]) }), /!\[shot\]\(images\/a\.png\)/);
});

test('PDF embeds JPEG bytes with correct byte offsets', async () => {
  const jpeg = Uint8Array.from([0xFF, 0xD8, 0xFF, 0x80, 0xFE, 0xD9]);
  const conv = chat('café\n\n![a](https://x.test/a.jpg)');
  const pdf = makePdf(conv, { images: new Map([['https://x.test/a.jpg', { jpeg, width: 400, height: 300 }]]) });
  const bytes = Buffer.from(await pdf.arrayBuffer());
  const text = bytes.toString('latin1');
  assert.match(text, /\/Subtype \/Image \/Width 400 \/Height 300/);
  assert.match(text, /\/Im0 Do/);
  assert.ok(bytes.includes(Buffer.from(jpeg)));
  const xref = Number(text.match(/startxref\n(\d+)/)[1]);
  assert.equal(text.slice(xref, xref + 4), 'xref');
  const offsets = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n /gm)].map(m => Number(m[1]));
  offsets.forEach((offset, i) => assert.ok(text.startsWith(`${i + 1} 0 obj`, offset)));
});

test('non-image downloads are rejected', () => {
  assert.equal(sniffImage(new TextEncoder().encode('<!doctype html><title>Sign in</title>')), null);
  assert.equal(sniffImage(Uint8Array.from([0xFF, 0xD8, 0xFF, 0])).ext, 'jpg');
});
