// GENERATED FILE — do not edit. Run: npm run build:userscript

/* ===== templates/userscript-header.js ===== */
// ==UserScript==
// @name         ChatVault — Export any LLM chat (MD / PDF / ZIP)
// @namespace    https://github.com/Chimthuwu/chatvault
// @version      3.8.0
// @updateURL    https://raw.githubusercontent.com/Chimthuwu/chatvault/main/userscripts/chatvault.user.js
// @downloadURL  https://raw.githubusercontent.com/Chimthuwu/chatvault/main/userscripts/chatvault.user.js
// @description  Vertical ChatVault sidebar with agent handoff, ChatGPT archive and beautify, exports, and automatic continuation retrieval.
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_xmlhttpRequest
// @connect      googleusercontent.com
// @connect      google.com
// @connect      oaiusercontent.com
// @connect      chatgpt.com
// @connect      claude.ai
// @connect      grok.com
// @connect      x.ai
// @connect      twimg.com
// @connect      *
// @match        https://app.devin.ai/*
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @match        https://claude.ai/*
// @match        https://gemini.google.com/*
// @match        https://g.co/*
// @match        https://grok.com/*
// @match        https://x.com/*
// @match        https://chat.deepseek.com/*
// @match        https://perplexity.ai/*
// @match        https://www.perplexity.ai/*
// @match        https://copilot.microsoft.com/*
// @match        https://www.bing.com/chat/*
// @match        https://chat-vault.pages.dev/*
// @match        https://*.chat-vault.pages.dev/*
// @noframes
// @run-at       document-idle
// ==/UserScript==

/* ===== site/core.js ===== */
// ChatVault core — shared, dependency-free conversation model + exporters.
// Used by the web app, the Worker API, the Hermes skill CLI and the userscript.
// No DOM and no network access in this file.

const PLATFORMS = [
  { id: 'chatgpt', label: 'ChatGPT', hosts: ['chatgpt.com', 'chat.openai.com'], share: /^\/share\/[^/]+/, structured: true },
  { id: 'claude', label: 'Claude', hosts: ['claude.ai'], share: /^\/share\/[^/]+/, structured: false },
  { id: 'gemini', label: 'Gemini', hosts: ['gemini.google.com', 'g.co'], share: /^\/(gemini\/)?share\/[^/]+/, structured: false },
  { id: 'grok', label: 'Grok', hosts: ['grok.com', 'x.com'], share: /^\/grok\/share\//, structured: false },
  { id: 'deepseek', label: 'DeepSeek', hosts: ['chat.deepseek.com'], share: /^\/s\//, structured: false },
  { id: 'perplexity', label: 'Perplexity', hosts: ['www.perplexity.ai', 'perplexity.ai'], share: /^\/search\//, structured: false },
  { id: 'devin', label: 'Devin', hosts: ['app.devin.ai'], share: /(?!)/, structured: false, browserOnly: true },
  { id: 'copilot', label: 'Copilot', hosts: ['copilot.microsoft.com', 'bing.com'], share: /\/chat\//, structured: false }
];

function platformForHost(hostname = '') {
  const host = String(hostname).toLowerCase().replace(/^www\./, '');
  return PLATFORMS.find(p => p.hosts.some(h => host === h || host.endsWith('.' + h))) || null;
}

// Private Devin sessions can only be read in the user's signed-in browser.
// Accept session tabs as well, but never artifact/share-looking or directory URLs.
function devinSessionId(url) {
  if (!url || url.origin !== 'https://app.devin.ai' || url.username || url.password) return null;
  return url.pathname.match(/^\/sessions\/([A-Za-z0-9_-]{4,256})(?:\/tab\/[^/]+)?\/?$/)?.[1] || null;
}

function slugify(value, max = 90) {
  return String(value || '')
    .replace(/[<>:"\/\\|?*\x00-\x1F]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, max) || 'conversation';
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

function imageMarkdown(url, alt) {
  const label = String(alt || 'Image').replace(/[\[\]\r\n]+/g, ' ').trim() || 'Image';
  const target = String(url || '').replace(/[ ()\r\n]/g, ch => '%' + ch.charCodeAt(0).toString(16).padStart(2, '0'));
  return `![${label}](${target})`;
}

// Matches code (group 1, left untouched) or a Markdown image (alt, url).
const IMAGE_OR_CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)|!\[([^\]\n]*)\]\(([^()\s]+)\)/g;

function replaceImages(text, replacer) {
  return String(text || '').replace(IMAGE_OR_CODE, (match, code, alt, url) => code ? match : replacer({ alt, url, match }));
}

function splitImages(text) {
  const source = String(text || '');
  const segments = [];
  let last = 0;
  for (const found of source.matchAll(IMAGE_OR_CODE)) {
    if (found[1]) continue;
    if (found.index > last) segments.push({ type: 'text', text: source.slice(last, found.index) });
    segments.push({ type: 'image', alt: found[2], url: found[3] });
    last = found.index + found[0].length;
  }
  if (last < source.length) segments.push({ type: 'text', text: source.slice(last) });
  return segments;
}

function collectImageUrls(conv) {
  const urls = new Set();
  for (const message of conv?.messages || []) {
    for (const segment of splitImages(messageToText(message))) {
      if (segment.type === 'image') urls.add(segment.url);
    }
  }
  return [...urls];
}

function contentToText(block) {
  if (!block) return '';
  if (typeof block === 'string') return block;
  switch (block.type) {
    case 'text': return String(block.text || '');
    case 'code': return '```' + (block.language || '') + '\n' + String(block.text || '') + '\n```';
    case 'math': return '$$\n' + String(block.text || '') + '\n$$';
    case 'image': return block.url ? imageMarkdown(block.url, block.alt) : `[Image: ${block.alt || 'unavailable'}]`;
    case 'file': return block.url ? `[${block.name || 'Attachment'}](${block.url})` : `[Attachment: ${block.name || 'file'}]`;
    case 'table': {
      const rows = Array.isArray(block.rows) ? block.rows : [];
      if (!rows.length) return '';
      const cells = rows.map(r => '| ' + (Array.isArray(r) ? r : []).map(c => String(c ?? '').replace(/\|/g, '\\|')).join(' | ') + ' |');
      return cells[0] + '\n| ' + cells[0].split('|').slice(1, -1).map(() => '---').join(' | ') + ' |\n' + cells.slice(1).join('\n');
    }
    case 'tool_call': case 'tool_result':
      return `**${block.type}**${block.toolName ? ` (${block.toolName})` : ''}\n\n${String(block.text || '')}`;
    default:
      return String(block.text || block.content || '');
  }
}

function messageToText(message) {
  return (message.content || []).map(contentToText).filter(Boolean).join('\n\n').trim();
}

function roleFrom(value) {
  const role = String(value ?? '').toLowerCase();
  if (role === 'human' || role === 'user' || role === 'you') return 'user';
  if (['assistant', 'model', 'ai', 'bot', 'gpt', 'system-assistant'].includes(role)) return 'assistant';
  if (role === 'system') return 'system';
  if (['tool', 'function', 'tool_result'].includes(role)) return 'tool';
  return null;
}

function blocksFrom(value) {
  if (Array.isArray(value)) {
    return value.map(v => typeof v === 'string' ? { type: 'text', text: v } : v).filter(Boolean);
  }
  if (typeof value === 'string') return [{ type: 'text', text: value }];
  if (value && typeof value === 'object') {
    if (typeof value.text === 'string' && Object.keys(value).length <= 3) return [{ type: 'text', text: value.text }];
    if (Array.isArray(value.parts)) return blocksFrom(value.parts);
  }
  return [];
}

function normalizeMessages(raw) {
  const out = [];
  const seen = new Set();
  for (const item of raw || []) {
    if (!item || typeof item !== 'object') continue;
    const role = roleFrom(item.role ?? item.author?.role ?? item.author ?? item.sender);
    if (!role) continue;
    let content = blocksFrom(item.content ?? item.parts ?? item.text ?? item.message);
    content = content.map(b => {
      if (typeof b === 'string') return { type: 'text', text: b };
      if (b?.type === 'image' || b?.image_url || b?.asset_pointer) {
        const url = typeof b.image_url === 'string' ? b.image_url : b.image_url?.url;
        return { type: 'image', url: url || '', alt: b.alt || 'Image' };
      }
      if (b?.type === 'code' || typeof b?.code === 'string') {
        return { type: 'code', text: b.code ?? b.text ?? '', language: b.language || '' };
      }
      if (b?.type === 'text' || typeof b?.text === 'string') return { type: 'text', text: String(b.text || '') };
      return b;
    }).filter(b => b && (b.url || b.text || b.rows));
    if (!content.length) continue;
    const text = content.map(contentToText).join('\n');
    const id = String(item.id || `${role}:${text.slice(0, 120)}`);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      role,
      timestamp: item.timestamp || item.create_time || item.created_at || null,
      content,
      metadata: item.metadata || undefined
    });
  }
  return out;
}

function toConversation({ id = 'conversation', title = 'Conversation', source = '', messages = [], platform = 'generic', method = 'import', warnings = [] }) {
  const normalized = normalizeMessages(messages);
  return {
    id, title, source, exportedAt: new Date().toISOString(), messages: normalized,
    metadata: {
      platform,
      extractionMethod: method,
      messageCount: normalized.length,
      warnings: warnings.filter(Boolean)
    }
  };
}


/**
 * Normalize ChatGPT continuation suffixes for safe same-title grouping.
 * Only a trailing numeric copy suffix is removed; unrelated title differences remain.
 */
function normalizeConversationTitle(title = '') {
  return String(title || '')
    .normalize('NFKC')
    .replace(/\s+\(\d+\)\s*$/, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase();
}

function continuationTitlesMatch(a, b) {
  const left = normalizeConversationTitle(a);
  const right = normalizeConversationTitle(b);
  return !!left && left === right;
}

/**
 * Detect ChatGPT's explicit "Continued from [title](.../c/<id>)" marker.
 * Returns a parent reference only for a valid ChatGPT conversation URL.
 */
function extractContinuationReference(messages = []) {
  const opening = (messages || []).slice(0, 5).map(messageToText).join('\n');
  const match = opening.match(/Continued\s+from\s+\[([^\]]+)\]\((https?:\/\/[^)]+)\)/i)
    || opening.match(/Continued\s+from\s+(https?:\/\/\S+)/i);
  if (!match) return null;
  const urlText = match[2] || match[1];
  let url;
  try { url = new URL(urlText); } catch { return null; }
  if (url.protocol !== 'https:' ||
      (!/(^|\.)chatgpt\.com$/.test(url.hostname) && url.hostname !== 'chat.openai.com')) return null;
  const parentId = url.pathname.match(/\/c\/([A-Za-z0-9_-]+)/)?.[1];
  if (!parentId) return null;
  return {
    parentId,
    parentTitle: match[2] ? match[1].trim() : 'Previous conversation',
    parentUrl: url.href
  };
}

function timeLine(message) {
  if (!message.timestamp) return '';
  const t = typeof message.timestamp === 'number'
    ? new Date(message.timestamp > 1e12 ? message.timestamp : message.timestamp * 1000).toISOString()
    : String(message.timestamp);
  return `<time>${t}</time>\n\n`;
}

function roleLabel(role) {
  return { user: 'You', assistant: 'Assistant', system: 'System', tool: 'Tool' }[role] || role;
}

function renderMarkdown(conv, { imagePaths } = {}) {
  // Inline data and page-local URLs are unreadable in a text file, so they become a short marker.
  const readable = text => replaceImages(text, ({ alt, url, match }) => {
    if (imagePaths?.has(url)) return imageMarkdown(imagePaths.get(url), alt);
    return /^(data|blob|file-service|sediment):/i.test(url) ? `[Image: ${alt || 'Image'}]` : match;
  });
  const meta = [
    `# ${conv.title || 'Conversation'}`,
    '',
    `> Source: ${conv.source || 'local import'}`,
    `> Exported: ${conv.exportedAt || new Date().toISOString()}`,
    `> Platform: ${conv.metadata?.platform || 'generic'}`,
    `> Extraction: ${conv.metadata?.extractionMethod || 'import'}`,
    `> Messages: ${conv.messages?.length || 0}`,
    ...(conv.metadata?.warnings || []).map(w => `> ⚠️ ${w}`),
    '',
    '---',
    ''
  ];
  const body = (conv.messages || []).map((m, i) =>
    `## ${i + 1}. ${roleLabel(m.role)}\n\n${timeLine(m)}${readable(messageToText(m))}`
  ).join('\n\n---\n\n');
  return meta.join('\n') + body + '\n';
}

function renderMessageHtml(m, i, images) {
  const body = splitImages(messageToText(m)).map(segment => {
    if (segment.type === 'text') {
      return segment.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
    }
    const src = images?.get(segment.url)?.dataUrl ||
      (/^(https?:|data:image\/)/i.test(segment.url) ? segment.url : '');
    return src
      ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(segment.alt)}">`
      : `[Image: ${escapeHtml(segment.alt || 'Image')} (not available)]`;
  }).join('');
  return `<section class="message ${escapeHtml(m.role)}"><h2>${i + 1}. ${escapeHtml(roleLabel(m.role))}</h2>` +
    (m.timestamp ? `<p class="time">${escapeHtml(String(m.timestamp))}</p>` : '') +
    `<div class="body">${body}</div></section>`;
}

function renderHtml(conv, { print = false, images } = {}) {
  const warning = (conv.metadata?.warnings || []).length
    ? `<div class="warnings">${conv.metadata.warnings.map(w => `<p>⚠️ ${escapeHtml(w)}</p>`).join('')}</div>` : '';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(conv.title || 'Conversation')}</title>
<style>
:root{color-scheme:light}body{margin:0;background:#f5f7f7;color:#18302e;font:16px/1.65 system-ui,sans-serif}
header{max-width:860px;margin:0 auto;padding:42px 24px 20px}h1{font-size:2rem;margin:0 0 12px;color:#0d3b34}
.meta{color:#5b7773;font-size:.85rem;line-height:1.7}.warnings{max-width:860px;margin:0 auto 20px;padding:12px 18px;background:#fff6e5;border-left:4px solid #e0a32b}
main{max-width:860px;margin:0 auto;padding:0 24px 60px}.message{background:#fff;border:1px solid #d9e5e2;border-radius:12px;padding:20px 24px;margin:18px 0;break-inside:avoid}
.message.user{background:#eff8f5;border-left:4px solid #14a98c}.message h2{font-size:1rem;margin:0 0 8px;color:#0f6c5c;text-transform:uppercase;letter-spacing:.06em}
.body img{display:block;max-width:100%;max-height:920px;height:auto;margin:10px 0;break-inside:avoid}
.time{font-size:.75rem;color:#7a918d;margin:0 0 12px}.body{white-space:normal;overflow-wrap:anywhere}
header+main{border-top:1px solid #d9e5e2}@page{size:A4;margin:18mm}
@media print{body{background:#fff}.message{box-shadow:none;border-color:#ccc}header{padding-top:0}}
</style></head><body>
<header><h1>${escapeHtml(conv.title || 'Conversation')}</h1>
<div class="meta">Source: ${escapeHtml(conv.source || 'local import')}<br>Exported: ${escapeHtml(conv.exportedAt || '')}<br>
Platform: ${escapeHtml(conv.metadata?.platform || 'generic')} · Messages: ${conv.messages?.length || 0}</div></header>
${warning}<main>${(conv.messages || []).map((m, i) => renderMessageHtml(m, i, images)).join('')}</main>
${print ? '<script>window.addEventListener("load",()=>setTimeout(()=>window.print(),400));<\/script>' : ''}
</body></html>`;
}

// Parse a platform JSON export or a generic {role, content} array into a conversation.
function parseImport(text, source = 'local import') {
  let data;
  try { data = JSON.parse(text); }
  catch { throw new Error('That is not valid JSON. Paste a .json conversation export instead.'); }

  const deepFind = (root, predicate, depth = 0, seen = new WeakSet()) => {
    if (!root || typeof root !== 'object' || depth > 8 || seen.has(root)) return null;
    seen.add(root);
    if (predicate(root)) return root;
    for (const value of Object.values(root)) {
      if (value && typeof value === 'object') {
        const found = deepFind(value, predicate, depth + 1, seen);
        if (found) return found;
      }
    }
    return null;
  };
  const looksLikeMessages = v => Array.isArray(v) && v.length > 0 && v.some(m => m && typeof m === 'object' &&
    (m.author?.role || m.role || m.sender) && (m.content !== undefined || m.text !== undefined || m.content?.parts));

  let title = 'Imported conversation';
  let messages = null;

  if (Array.isArray(data)) {
    const exported = data.find(c => c && (c.mapping || c.chat_messages || Array.isArray(c.messages)));
    if (exported) data = exported;
  }
  if (data && typeof data === 'object') {
    title = data.title || data.name || data.conversation?.title || title;
    if (data.mapping) {
      const mapping = data.mapping;
      const current = data.current_node || data.current_node_id;
      const ordered = [];
      if (current && mapping[current]) {
        let id = current;
        const seen = new Set();
        while (id && mapping[id] && !seen.has(id)) {
          seen.add(id);
          if (mapping[id].message) ordered.unshift(mapping[id].message);
          id = mapping[id].parent;
        }
      }
      if (!ordered.length) {
        for (const node of Object.values(mapping)) if (node?.message) ordered.push(node.message);
      }
      messages = ordered;
    } else if (Array.isArray(data.chat_messages)) {
      messages = data.chat_messages;
    } else if (Array.isArray(data.messages)) {
      messages = data.messages;
    } else if (Array.isArray(data.conversation?.messages)) {
      messages = data.conversation.messages;
    } else {
      const found = deepFind(data, looksLikeMessages);
      if (found) messages = found;
    }
  }
  if (!messages) throw new Error('No messages found in that JSON. Try a ChatGPT/Claude/Gemini/Grok/DeepSeek export, or a plain array of {role, content} objects.');
  const normalized = normalizeMessages(messages);
  if (!normalized.length) throw new Error('Messages were found but none had a recognized role (user/assistant).');
  return toConversation({ title, source, messages: normalized, platform: 'import', method: 'JSON import' });
}

function validateConversation(value) {
  return !!(value && typeof value === 'object' && Array.isArray(value.messages) && value.messages.length <= 20000 &&
    value.messages.every(m => m && typeof m === 'object' && Array.isArray(m.content)));
}

function downloadBlob(blob, filename) {
  if (typeof document === 'undefined') throw new Error('downloadBlob requires a browser');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// Pass a popup opened during the click when the HTML takes a while to build, or it gets blocked.
function openPrintWindow(html, popup) {
  if (typeof window === 'undefined') throw new Error('openPrintWindow requires a browser');
  popup = popup || window.open('', '_blank');
  if (!popup) throw new Error('Popup blocked. Allow popups for this site and try again.');
  popup.document.open();
  popup.document.write(html);
  popup.document.close();
  return popup;
}

/* ===== site/archive.js ===== */
// Dependency-free ZIP and PDF writers for ChatVault.
// ZIP uses the STORE method (no compression library needed).
// PDF is a real, text-selectable A4 document using the standard Helvetica fonts.
// Non-WinAnsi characters are transliterated; use "Print-perfect PDF" for full Unicode.
// Images are embedded when the caller supplies their JPEG bytes (makePdf's `images` map).



const encoder = new TextEncoder();

function crc32(bytes) {
  let table = crc32.table;
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    crc32.table = table;
  }
  let crc = 0xFFFFFFFF;
  for (const byte of bytes) crc = table[(crc ^ byte) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  return encoder.encode(String(data));
}

// files: [{ name: 'a.md', data: string | Uint8Array }]
function makeZip(files) {
  const entries = files.map(f => ({ name: encoder.encode(f.name), data: toBytes(f.data) }));
  const chunks = [];
  const central = [];
  let offset = 0;
  const u16 = n => [n & 0xFF, (n >> 8) & 0xFF];
  const u32 = n => [n & 0xFF, (n >> 8) & 0xFF, (n >> 16) & 0xFF, (n >>> 24) & 0xFF];

  for (const entry of entries) {
    const crc = crc32(entry.data);
    const local = [
      ...u32(0x04034B50), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
      ...u32(crc), ...u32(entry.data.length), ...u32(entry.data.length),
      ...u16(entry.name.length), ...u16(0)
    ];
    chunks.push(new Uint8Array(local), entry.name, entry.data);
    central.push({
      header: new Uint8Array([
        ...u32(0x02014B50), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
        ...u32(crc), ...u32(entry.data.length), ...u32(entry.data.length),
        ...u16(entry.name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)
      ]),
      name: entry.name
    });
    offset += local.length + entry.name.length + entry.data.length;
  }
  const centralSize = central.reduce((n, c) => n + c.header.length + c.name.length, 0);
  const end = new Uint8Array([
    ...u32(0x06054B50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length),
    ...u32(centralSize), ...u32(offset), ...u16(0)
  ]);
  return new Blob([...chunks, ...central.flatMap(c => [c.header, c.name]), end], { type: 'application/zip' });
}

const SUBSTITUTIONS = {
  '‘': "'", '’': "'", '“': '"', '”': '"', '–': '-', '—': '-', '…': '...', '•': '*',
  '→': '->', '←': '<-', '≥': '>=', '≤': '<=', '×': 'x', ' ': ' ', '′': "'", '″': '"'
};

function pdfText(value) {
  let out = '';
  for (const ch of String(value)) {
    if (SUBSTITUTIONS[ch] !== undefined) { out += SUBSTITUTIONS[ch]; continue; }
    const code = ch.codePointAt(0);
    if (code >= 32 && code <= 126) { out += ch; continue; }
    if (code >= 160 && code <= 255) { out += String.fromCharCode(code); continue; }
    out += '?';
  }
  return out.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function wrap(text, width) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let current = '';
  for (const word of words) {
    if (current.length + word.length + 1 > width && current) { lines.push(current); current = word; }
    else current = current ? current + ' ' + word : word;
  }
  if (current) lines.push(current);
  return lines.length ? lines : [''];
}

function pdfLines(conv, images) {
  const lines = [{ text: conv.title || 'Conversation', font: 'F2', size: 17 }];
  lines.push({ text: `Source: ${conv.source || 'local import'}`, size: 9 });
  lines.push({ text: `Exported: ${conv.exportedAt || ''}  |  Platform: ${conv.metadata?.platform || 'generic'}`, size: 9 });
  lines.push({ text: `Messages: ${conv.messages?.length || 0}`, size: 9 });
  lines.push({ text: ' ', size: 9 });
  for (const [i, m] of (conv.messages || []).entries()) {
    lines.push({ text: `--- ${i + 1}. ${roleLabel(m.role)} ${m.timestamp ? '(' + m.timestamp + ')' : ''} ---`, font: 'F2', size: 11 });
    const addText = value => {
      for (const raw of value.split('\n')) {
        if (raw.length > 96) lines.push(...wrap(raw, 96).map(text => ({ text, size: 10 })));
        else lines.push({ text: raw, size: 10 });
      }
    };
    for (const segment of splitImages(messageToText(m))) {
      if (segment.type === 'text') {
        const text = segment.text.replace(/^\n+|\n+$/g, '');
        if (text) addText(text);
      } else if (images?.get(segment.url)?.jpeg) {
        lines.push({ image: images.get(segment.url) });
      } else {
        addText(`[Image: ${segment.alt || 'Image'} (not available)]`);
        if (/^https?:/i.test(segment.url)) addText(segment.url);
      }
    }
    lines.push({ text: ' ', size: 10 });
  }
  for (const warning of conv.metadata?.warnings || []) lines.push({ text: 'WARNING: ' + warning, size: 9 });
  return lines;
}

// PDF strings are single-byte: one byte per character keeps WinAnsi text and xref offsets correct.
function latin1(text) {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xFF;
  return bytes;
}

// Minimal, valid PDF 1.4 with selectable text and embedded JPEG images. Returns a Blob.
function makePdf(conv, { images } = {}) {
  const lines = pdfLines(conv, images);
  const pictures = [];
  const pages = [];
  let current = { ops: [], used: new Set() };
  let y = 796;
  const newPage = () => { pages.push(current); current = { ops: [], used: new Set() }; y = 796; };
  const imageScale = ({ width, height }) => Math.min(0.75, 491 / width, 734 / height);
  for (const [i, line] of lines.entries()) {
    // Keep a message heading on the same page as the picture that follows it.
    const next = line.size === 11 && lines[i + 1]?.image;
    if (next && current.ops.length && y - 5 - next.height * imageScale(next) < 48) newPage();
    if (line.image) {
      const { width, height } = line.image;
      const scale = imageScale(line.image);
      const w = width * scale;
      const h = height * scale;
      if (current.ops.length && y + 10 - h < 48) newPage();
      let index = pictures.indexOf(line.image);
      if (index < 0) index = pictures.push(line.image) - 1;
      const bottom = y + 10 - h;
      current.ops.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} 52 ${bottom.toFixed(2)} cm /Im${index} Do Q`);
      current.used.add(index);
      y = Math.floor(bottom - 18);
      continue;
    }
    const leading = (line.size || 10) + 4;
    if (y < 62) newPage();
    current.ops.push(`BT /${line.font || 'F1'} ${line.size || 10} Tf 52 ${y} Td (${pdfText(line.text)}) Tj ET`);
    y -= leading;
  }
  if (current.ops.length || !pages.length) pages.push(current);

  // Objects: 1 catalog, 2 page tree, 3-4 fonts, then images, then a page + content pair per page.
  const firstPage = 5 + pictures.length;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${firstPage + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'
  ];
  for (const picture of pictures) {
    objects.push([
      `<< /Type /XObject /Subtype /Image /Width ${picture.width} /Height ${picture.height} /ColorSpace /DeviceRGB ` +
        `/BitsPerComponent 8 /Filter /DCTDecode /Length ${picture.jpeg.length} >>\nstream\n`,
      picture.jpeg,
      '\nendstream'
    ]);
  }
  for (const page of pages) {
    const stream = page.ops.join('\n') + '\n';
    const xobjects = page.used.size
      ? ` /XObject << ${[...page.used].map(i => `/Im${i} ${5 + i} 0 R`).join(' ')} >>` : '';
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xobjects} >> /Contents ${objects.length + 2} 0 R >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
  }

  const chunks = [];
  let length = 0;
  const write = part => {
    const bytes = typeof part === 'string' ? latin1(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  write('%PDF-1.4\n');
  const offsets = [0];
  objects.forEach((obj, i) => {
    offsets.push(length);
    write(`${i + 1} 0 obj\n`);
    [obj].flat().forEach(write);
    write('\nendobj\n');
  });
  const xref = length;
  write(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  for (let i = 1; i <= objects.length; i++) write(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  write(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}

async function blobBytes(blob) {
  return new Uint8Array(await blob.arrayBuffer());
}

/* ===== site/beautify.js ===== */
// ChatVault Phase 2 — document beautification pipeline.
// Rules: never rewrite the content layer. Only presentation is normalized.
// Code fences and inline code are protected before any transformation.
// Pure, dependency-free ESM — shared by the web app, CLI and generated userscript.


const STYLES = [
  { id: 'clean', label: 'Clean Markdown', description: 'Minimal, readable, portable.' },
  { id: 'report', label: 'Technical Report', description: 'Metadata header, TOC, consistent sections.' },
  { id: 'kb', label: 'Knowledge Base', description: 'At-a-glance summary, topics and references.' },
  { id: 'raw', label: 'Raw Archive', description: 'Original content, untouched.' }
];

const DATE_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const day = date.getUTCDate();
  const month = DATE_MONTHS[date.getUTCMonth()];
  const year = date.getUTCFullYear();
  const time = date.toISOString().slice(11, 16);
  return `${day} ${month} ${year}, ${time} UTC`;
}

function detectInputType(text) {
  const value = String(text || '').trim();
  if (!value) return 'empty';
  if (/^[\[{]/.test(value)) {
    try { JSON.parse(value); return 'json'; } catch { /* not JSON */ }
  }
  if (/<(?:!doctype|html|body|div|p|article|section)\b/i.test(value)) return 'html';
  if (/^#{1,6}\s/m.test(value) || /```/.test(value) || /^\s*[-*+]\s+/m.test(value)) return 'markdown';
  return 'text';
}

// ---------- protected content manager ----------

function tokenizer(text, tag) {
  let prefix = '\uE000CV' + tag;
  while (text.includes(prefix)) prefix += '\uE001';
  const tokens = new Map();
  return {
    store(value) {
      const key = prefix + tokens.size + '\uE001';
      tokens.set(key, value);
      return key;
    },
    tokens
  };
}

function isFenceLine(line, char, length) {
  const trimmed = line.trim();
  return trimmed.length === length && [...trimmed].every(c => c === char);
}

function protectContent(sourceText) {
  const text = String(sourceText ?? '');
  const fences = tokenizer(text, 'F');
  const lines = text.split('\n');
  const masked = [];

  for (let i = 0; i < lines.length; i++) {
    const open = lines[i].match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (!open) { masked.push(lines[i]); continue; }
    const marker = open[1];
    const char = marker[0];
    const length = marker.length;
    const block = [lines[i]];
    let closed = false;
    while (++i < lines.length) {
      block.push(lines[i]);
      if (isFenceLine(lines[i], char, length)) { closed = true; break; }
    }
    if (!closed) { masked.push(...block); continue; }
    masked.push(fences.store(block.join('\n')));
  }

  const inline = tokenizer(masked.join('\n'), 'I');
  let out = '';
  const maskedText = masked.join('\n');
  for (let i = 0; i < maskedText.length;) {
    if (maskedText[i] === '`') {
      let run = 1;
      while (maskedText[i + run] === '`') run++;
      const marker = '`'.repeat(run);
      const end = maskedText.indexOf(marker, i + run);
      if (end >= 0 && maskedText[end + run] !== '`') {
        out += inline.store(maskedText.slice(i, end + run));
        i = end + run;
        continue;
      }
    }
    out += maskedText[i++];
  }
  return { text: out, tokens: new Map([...fences.tokens, ...inline.tokens]) };
}

function restoreContent(text, tokens) {
  let out = String(text ?? '');
  // Longest keys first so a short key can never partially consume a longer one.
  for (const [key, value] of [...tokens].sort((a, b) => b[0].length - a[0].length)) {
    out = out.split(key).join(value);
  }
  return out;
}

// ---------- normalizers ----------

const META_RE = /^\s*>?\s*\*{0,2}(Title|Source|Exported|Messages|Platform|Extraction)\*{0,2}\s*:\s*(.*?)\s*$/i;
const SEPARATOR_RE = /^\s*(?:-{3,}|\*{3,}|_{3,}|={4,})\s*$/;

function extractMetadata(text) {
  const meta = {};
  for (const line of String(text).split('\n')) {
    const match = line.match(META_RE);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2].replace(/^\[([^\]]+)\]\([^)]+\)$/, '$1').replace(/\*+/g, '').trim();
    if (value && !meta[key]) meta[key] = value;
  }
  return meta;
}

function isSetextUnderline(line) {
  return /^\s*(=+|-+)\s*$/.test(line);
}

function normalizeHeadings(text) {
  const lines = String(text).split('\n');
  const converted = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const next = lines[i + 1] || '';
    if (line.trim() && !SEPARATOR_RE.test(line) && isSetextUnderline(next) && !/^\s*[-*+]\s/.test(line) && line.length < 160) {
      converted.push(next.trim()[0] === '=' ? '# ' + line.trim() : '## ' + line.trim());
      i++;
      continue;
    }
    const atx = line.match(/^\s*(#{1,6})\s*(.*?)\s*#*\s*$/);
    if (atx) {
      converted.push('#'.repeat(atx[1].length) + ' ' + atx[2].trim());
      continue;
    }
    converted.push(line);
  }
  const headingIndexes = converted.map((line, index) => line.match(/^#{1,6} /) ? index : -1).filter(i => i >= 0);
  const firstHeading = headingIndexes[0];
  let previous = 0;
  return converted.map((line, index) => {
    const match = line.match(/^(#{1,6}) (.*)$/);
    if (!match) return line;
    let level = match[1].length;
    if (index === firstHeading && index <= 1) level = 1;
    else if (previous && level > previous + 1) level = previous + 1;
    previous = level;
    return '#'.repeat(level) + ' ' + match[2];
  }).join('\n');
}

function normalizeWhitespace(text) {
  const lines = String(text).replace(/[ \t]+$/gm, '').split('\n');
  const out = [];
  let blanks = 0;
  for (const line of lines) {
    if (!line.trim()) { blanks++; if (blanks <= 1) out.push(''); continue; }
    blanks = 0;
    out.push(line);
  }
  return out.join('\n').replace(/^\n+/, '').replace(/\n+$/, '') + '\n';
}

function normalizeSeparators(text) {
  const lines = String(text).split('\n');
  const out = [];
  for (const line of lines) {
    if (SEPARATOR_RE.test(line)) {
      if (out.length && SEPARATOR_RE.test(out[out.length - 1] || '')) continue;
      out.push('---');
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

function normalizeLists(text) {
  return String(text)
    .split('\n')
    .map(line => line.replace(/^(\s*)([*+])\s+/, (_, indent, marker) => {
      const width = Math.floor(indent.length / 2) * 2;
      return ' '.repeat(width) + (marker === '*' || marker === '+' ? '-' : marker) + ' ';
    }))
    .join('\n');
}

function normalizeTables(text) {
  return String(text).split('\n').map(line => {
    if (!line.includes('|')) return line;
    if (!/^\s*\|?[\s:|-]+\|?\s*$/.test(line)) return line;
    const columns = line.split('|').length - (line.trim().startsWith('|') ? 2 : 1);
    if (columns <= 0) return line;
    return '| ' + Array(columns).fill('---').join(' | ') + ' |';
  }).join('\n');
}

function autolinkUrls(text) {
  return String(text).replace(
    /(?<![\]("'`<])https?:\/\/[^\s<>)\]"'`]+/g,
    url => `[${url}](${url})`
  );
}

function normalizeTimestamps(text) {
  return String(text)
    .replace(/<time>\s*([^<]+)\s*<\/time>/gi, (_, iso) => formatDate(iso) || iso)
    .replace(/\b(20\d\d-\d\d-\d\dT\d\d:\d\d(?::\d\d)?(?:\.\d+)?Z)\b/g, (_, iso) => formatDate(iso));
}

function stripMd(value) {
  return String(value).replace(/\uE000.*?\uE001/g, '').replace(/\*+/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, '').trim();
}

function anchorSlug(value) {
  return stripMd(value).toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s+/g, '-').replace(/-+/g, '-') || 'section';
}

function generateToc(text, { maxLevel = 3, skipFirst = true } = {}) {
  const headings = String(text).split('\n')
    .map(line => line.match(/^(#{1,6}) (.*)$/))
    .filter(Boolean)
    .map((match, index) => ({ level: match[1].length, title: match[2], index }))
    .filter(h => h.level <= maxLevel);
  if (skipFirst && headings.length && headings[0].level === 1) headings.shift();
  if (!headings.length) return '';
  const seen = new Map();
  const lines = headings.map(h => {
    const base = anchorSlug(h.title);
    const count = (seen.get(base) || 0) + 1;
    seen.set(base, count);
    const anchor = count === 1 ? base : base + '-' + count;
    return `${'  '.repeat(Math.max(0, h.level - 1))}- [${stripMd(h.title)}](#${anchor})`;
  });
  return '## Contents\n\n' + lines.join('\n') + '\n';
}

function insertAfterHeading(text, block) {
  const lines = String(text).split('\n');
  let insertAt = -1;
  for (let i = 0; i < Math.min(lines.length, 20); i++) {
    if (/^# /.test(lines[i])) { insertAt = i + 1; break; }
  }
  if (insertAt < 0) insertAt = 0;
  while (insertAt < lines.length && !lines[insertAt].trim()) insertAt++;
  lines.splice(insertAt, 0, '', block.trim(), '');
  return lines.join('\n');
}

function formatMetadataHeader(meta = {}) {
  const rows = [];
  if (meta.source) rows.push(`**Source:** [Original conversation](${meta.source})`);
  if (meta.exported) rows.push(`**Exported:** ${formatDate(meta.exported)}`);
  if (meta.messages) rows.push(`**Messages:** ${meta.messages}`);
  if (meta.platform) rows.push(`**Platform:** ${meta.platform}`);
  if (meta.extraction) rows.push(`**Extraction:** ${meta.extraction}`);
  if (!rows.length) return '';
  return rows.map(row => '> ' + row).join('\n') + '\n';
}

function sectionSummaries(text) {
  const lines = String(text).split('\n');
  const sections = [];
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^## (.+)$/);
    if (!match) continue;
    const title = stripMd(match[1]);
    if (/^(Contents|At a glance|References)$/i.test(title)) continue;
    const body = [];
    for (let j = i + 1; j < lines.length && !/^#{1,2} /.test(lines[j]); j++) {
      if (lines[j].trim() && !/^(>|---|```)/.test(lines[j])) body.push(lines[j]);
    }
    const sentence = stripMd(body.join(' ')).match(/[^.!?\n]+[.!?]?/);
    if (sentence && sentence[0].length > 12) sections.push(`- **${title}:** ${sentence[0].trim().slice(0, 180)}`);
    if (sections.length >= 12) break;
  }
  return sections;
}

function collectReferences(text) {
  const urls = new Set();
  for (const match of String(text).matchAll(/https?:\/\/[^\s<>)\]"'`]+/g)) urls.add(match[0]);
  return [...urls].slice(0, 30).map((url, i) => `${i + 1}. ${url}`);
}

function enrichKnowledgeBase(text) {
  const summary = sectionSummaries(text);
  const references = collectReferences(text);
  let out = text;
  if (summary.length) out = insertAfterHeading(out, '## At a glance\n\n' + summary.join('\n'));
  if (references.length) out += '\n\n## References\n\n' + references.join('\n') + '\n';
  return out;
}

// ---------- main entry point ----------

function beautifyMarkdown(input, options = {}) {
  const source = String(input ?? '');
  const style = options.style || 'clean';
  if (style === 'raw') return source;

  const detected = extractMetadata(source);
  const { text: masked, tokens } = protectContent(source);
  let out = masked;

  if (options.normalize !== false) {
    out = normalizeHeadings(out);
    out = normalizeWhitespace(out);
    out = normalizeSeparators(out);
    out = normalizeLists(out);
    out = normalizeTables(out);
    if (options.urls !== false) out = autolinkUrls(out);
    if (options.timestamps !== false) out = normalizeTimestamps(out);
  }
  // Generate the TOC from the MASKED text so headings inside code fences are never listed.
  const wantToc = options.toc !== false && (options.toc || style === 'report' || style === 'kb');
  const tocBlock = wantToc ? generateToc(out) : '';
  out = restoreContent(out, tokens);
  out = out.split('\n').filter(line => !META_RE.test(line)).join('\n').replace(/^\n+/, '');

  if (style === 'kb') out = enrichKnowledgeBase(out);

  const meta = { ...detected, ...(options.metadata || {}) };
  const wantHeader = options.metadataHeader !== false && (style === 'report' || style === 'kb' || options.metadataHeader);
  const header = wantHeader ? formatMetadataHeader(meta) : '';
  const front = [header.trim(), tocBlock.trim()].filter(Boolean).join('\n\n');
  if (front) out = insertAfterHeading(out, front);
  return normalizeWhitespace(out);
}

function beautifyConversation(conv, options = {}) {
  const original = renderMarkdown(conv);
  const meta = {
    source: conv.source,
    exported: conv.exportedAt,
    messages: conv.messages?.length,
    platform: conv.metadata?.platform,
    extraction: conv.metadata?.extractionMethod
  };
  const clean = beautifyMarkdown(original, { ...options, style: 'clean', metadata: meta });
  const report = beautifyMarkdown(original, { ...options, style: 'report', metadata: meta });
  const kb = beautifyMarkdown(original, { ...options, style: 'kb', metadata: meta });
  return {
    original,
    variants: { raw: original, clean, report, kb },
    intelligenceReport: buildIntelligenceReport(conv),
    editorialPrompt: buildEditorialPrompt(conv)
  };
}


const PROPOSED_RE = /\b(propose|proposed|suggest|suggested|could|might|maybe|consider|option|idea|would be nice|possibly|recommend(?:ation)?|i(?:'|’)d (?:recommend|suggest|introduce|improve|add|use|keep|focus)|i would (?:recommend|suggest|introduce|improve|add|use|keep|focus))\b/i;
const CONSTRAINT_RE = /\b(must|must not|never|only|requires?|requirement|constraint|keep|preserve|avoid|do not|don't|cannot|can't)\b/i;
const STATUS_RE = /\b(already|currently|implemented|working|completed|done|built|deployed|verified|tested|existing|supports?)\b/i;
const QUESTION_RE = /\?|\b(unknown|unclear|not sure|needs? confirmation|open question|pending|blocked|TODO|TBD|not decided|not yet)\b/i;
const HANDOFF_DECISION_RE = /\b(decided|agreed|chose|approved|rejected|dropped|we will|going with|final choice)\b/i;
const USER_IDEA_RE = /\b(?:would be cool|it(?:'|’)d be cool|would be nice|would love|maybe|might be worth|could be (?:cool|useful|interesting)|would be great|it would be (?:great|nice|cool|interesting)|it'd be (?:great|nice|interesting))\b/i;
const USER_ACTION_RE = /\b(?:please|can you|could you|would you|how (?:else )?can we|i want|i'd like|we need|need to|let's|help me|show me|give me|make|build|create|add|fix|update|improve|change|remove|replace|redesign|implement|inspect|review|test|verify|write|draft|continue with|could be improved|needs? (?:some )?improvement|would benefit from|go right ahead|go ahead|do (?:your|ur) thing|carry on|proceed)\b/i;

function handoffExcerpt(value, limit = 420) {
  const clean = stripMd(value).replace(/\s+/g, ' ').trim();
  return clean.length <= limit ? clean : clean.slice(0, limit - 1).trimEnd() + '…';
}

// Screenshots and terminal transcripts are often pasted as text alongside the
// actual request. Keep the human sentence, but don't classify the UI as intent.
function looksLikeTerminalUi(value) {
  return /(?:Volley OS\s*[›>]|\bPaused\b|\bMilestone\s+\d+\s+of\s+\d+|[─━│┃]{3,}|[●○]{2,}|\b(?:Writer|Builder|Reviewer)\s+\d{1,2}:\d{2})/iu.test(value);
}

function isHandoffNoiseLine(line) {
  if (/^\s*<\/?(?:box|row|col|grid|badge|text|title|caption|icon|divider|list|flow|pressable|spacer|math)\b/i.test(line)) return true;
  if (/^(?:Volley OS\s*[›>]|Paused\b|Next:|Milestone\s+\d+\s+of\s+\d+|[●○◉◌┃│┌└╭╰─━]{2,})/u.test(line)) return true;
  if (/^[│┃]/u.test(line) || /[─━]{8,}/u.test(line)) return true;
  if (line.length > 180 && /(?:\s{3,}|[─━│┃●○])/u.test(line)) return true;
  return false;
}

function cleanHandoffIntentText(value) {
  const kept = [];
  let inFence = false;
  for (const raw of String(value || '').split('\n')) {
    let line = raw.trim();
    if (!line) continue;
    if (line.startsWith(String.fromCharCode(96).repeat(3)) || line.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (inFence || line.startsWith('>') || /^#{1,6}\s/.test(line)) continue;
    // A short request followed by a colon and a recognizable terminal dump is
    // the user's instruction; the remainder is display content, not a prompt.
    const colon = line.indexOf(':');
    if (colon > 0 && colon < 180 && looksLikeTerminalUi(line.slice(colon + 1))) {
      const prefix = line.slice(0, colon).trim();
      if (USER_ACTION_RE.test(prefix) || /\bmy\s+.+\s+(?:could|needs? to)\b/i.test(prefix)) {
        line = prefix;
      }
    }
    if (isHandoffNoiseLine(line)) continue;
    if (/<\/?(?:box|row|col|grid|badge|text|title|caption|icon|divider|list|flow|pressable|spacer)\b/i.test(line)) continue;
    kept.push(line);
  }
  return kept.join('\n').replace(/[ \t]+/g, ' ').trim();
}

function parseHandoffTranscript(text) {
  const messages = [];
  let current = null;
  let inFence = false;
  const flush = () => {
    if (!current) return;
    const body = current.lines.join('\n').replace(/^\s*<time>[^<]*<\/time>\s*/i, '').trim();
    if (body) messages.push({ role: current.role, content: [{ type: 'text', text: body }] });
    current = null;
  };
  for (const line of String(text || '').split('\n')) {
    if (line.startsWith(String.fromCharCode(96).repeat(3)) || /^\s*~{3,}/.test(line)) {
      inFence = !inFence;
      if (current) current.lines.push(line);
      continue;
    }
    const heading = !inFence && line.match(/^##\s+\d+\.\s+(You|User|Human|Assistant|AI)\s*$/i);
    if (heading) {
      flush();
      const label = heading[1].toLowerCase();
      current = { role: ['you', 'user', 'human'].includes(label) ? 'user' : 'assistant', lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  flush();
  return messages;
}

function deriveHandoffTitle(latestRequest, fallback = 'Conversation handoff') {
  const request = stripMd(latestRequest).replace(/\s+/g, ' ').trim();
  if (!request) return fallback;
  const parts = request.split(/(?<=[.!?])\s+/).map(part => part.trim()).filter(Boolean);
  const broadQuestion = /^(?:how else|what else|any ideas|what do you think|can we brainstorm|could we brainstorm|any suggestions)\b/i;
  let candidate = parts.find(part => part.length > 18 && !broadQuestion.test(part)) || parts[0] || request;
  candidate = candidate.replace(/^(?:please\s+|can you\s+|could you\s+|would you\s+|help me\s+)/i, '').replace(/[.!?]+$/, '').trim();
  if (!candidate) candidate = request;
  const title = handoffExcerpt(candidate, 88);
  return title.charAt(0).toLocaleUpperCase() + title.slice(1);
}

function buildAgentHandoff(input, titleHint = '') {
  const isConversation = input && typeof input === 'object' && Array.isArray(input.messages);
  const text = typeof input === 'string' ? input : renderMarkdown(input || {});
  const messages = isConversation ? input.messages : parseHandoffTranscript(text);
  const userMessages = messages.map((message, index) => ({ message, index: index + 1 }))
    .filter(({ message }) => message?.role === 'user' && messageToText(message).trim());
  const actionableUsers = userMessages.filter(({ message }) => {
    const cleaned = cleanHandoffIntentText(messageToText(message));
    return cleaned && (USER_ACTION_RE.test(cleaned) || USER_IDEA_RE.test(cleaned));
  });
  // A later bare repository/file link is supporting material, not a replacement
  // for the user's actual task request.
  const latestUser = actionableUsers.at(-1) || userMessages.at(-1);
  const latestRequest = latestUser ? cleanHandoffIntentText(messageToText(latestUser.message)) || messageToText(latestUser.message).trim() : '';
  const fallbackTitle = titleHint || (typeof input === 'string'
    ? (text.match(/^#\s+(.+)$/m)?.[1] || 'Conversation handoff')
    : (input?.title || 'Conversation handoff'));
  const title = titleHint || deriveHandoffTitle(latestRequest, fallbackTitle);
  const buckets = { decisions: [], constraints: [], ideas: [], proposals: [], progress: [], open: [], actions: [] };
  const seen = new Set();
  const add = (bucket, line, number, role, limit = 420) => {
    const value = handoffExcerpt(line, limit);
    const key = bucket + ':' + value.toLowerCase();
    if (value.length < 8 || seen.has(key)) return;
    seen.add(key);
    buckets[bucket].push({ value, source: 'message ' + number + ' (' + role + ')' });
  };

  for (const entry of messages.map((message, index) => ({ message, index: index + 1 }))) {
    const role = entry.message?.role || 'unknown';
    if (role !== 'user' && role !== 'assistant') continue;
    const body = messageToText(entry.message).trim();
    if (!body) continue;
    const intentLines = [];
    let inFence = false;
    for (const raw of body.split('\n')) {
      const line = raw.trim();
      if (line.startsWith(String.fromCharCode(96).repeat(3)) || line.startsWith('~~~')) {
        inFence = !inFence;
        continue;
      }
      if (inFence || !line || line.startsWith('>') || /^#{1,6}\s/.test(line)) continue;
      if (isHandoffNoiseLine(line) || /^\s*<\/?(?:box|row|col|grid|badge|text|title|caption|icon|divider|list|flow|pressable|spacer)\b/i.test(line)) continue;
      intentLines.push(line);
    }
    const cleanedUserText = role === 'user' ? cleanHandoffIntentText(body) : '';
    const classifiedLines = role === 'user' ? cleanedUserText.split('\n').filter(Boolean) : intentLines;
    for (const line of classifiedLines) {
      if (role === 'user' && HANDOFF_DECISION_RE.test(line) && !PROPOSED_RE.test(line)) add('decisions', line, entry.index, role);
      if (role === 'user' && CONSTRAINT_RE.test(line)) add('constraints', line, entry.index, role);
      if (role === 'assistant' && PROPOSED_RE.test(line)) add('proposals', line, entry.index, role);
      if (STATUS_RE.test(line)) add('progress', line, entry.index, role);
      if (QUESTION_RE.test(line) || /\b(waiting for|depends on|if we|unless)\b/i.test(line)) add('open', line, entry.index, role);
    }
    const classifiedBody = (role === 'user' ? classifiedLines : intentLines).join(' ').trim();
    if (role === 'user' && classifiedBody) {
      if (USER_IDEA_RE.test(classifiedBody)) add('ideas', classifiedBody, entry.index, role, 1400);
      if (USER_ACTION_RE.test(classifiedBody)) add('actions', classifiedBody, entry.index, role, 1400);
    }
  }

  const render = (heading, items, emptyNote) => {
    const lines = items.slice(-12).map(item => '- ' + item.value + ' _(source: ' + item.source + ')_');
    return '## ' + heading + '\n\n' + (lines.length ? lines.join('\n') : (emptyNote || '_No explicit items detected. Check the transcript before assuming none exist._')) + '\n';
  };
  const files = [...new Set(text.match(FILE_RE) || [])]
    .filter(value => !/(?:^|\/)(?:mnt\/data|tmp|temp|src_extracted|extracted)(?:\/|$)/i.test(value) && !/^sandbox:/i.test(value))
    .slice(0, 40);
  const repos = [...new Set(text.match(REPO_RE) || [])].slice(0, 20);
  const firstRequest = userMessages[0] ? handoffExcerpt(cleanHandoffIntentText(messageToText(userMessages[0].message)) || messageToText(userMessages[0].message), 1200) : '';
  const latestText = latestRequest.length > 3500 ? latestRequest.slice(0, 3500).trimEnd() + '\n\n[Latest request truncated; consult the full transcript.]' : latestRequest;
  const metadata = isConversation ? input.metadata || {} : {};

  return [
    '# Agent Handoff — ' + stripMd(title),
    '',
    '> Generated locally by ChatVault using deterministic extractive rules. This is a briefing aid, not a live project-state report.',
    '> Extracted statements retain speaker attribution. Assistant proposals are not user approval; progress claims are not proof of implementation.',
    '',
    '## Read this first',
    '',
    latestText || '_No user request was available. Read the transcript to establish the task._',
    '',
    '## Objective & original context',
    '',
    firstRequest || '_No opening user request was available._',
    '',
    '## Conversation metadata',
    '',
    '- **Conversation title:** ' + (isConversation ? input.title || 'Not supplied' : fallbackTitle),
    '- **Platform:** ' + (metadata.platform || 'Unknown'),
    '- **Extraction method:** ' + (metadata.extractionMethod || 'Unknown'),
    '- **Messages captured:** ' + (messages.length || 'Unknown'),
    '- **Source:** ' + (isConversation ? input.source || 'Not supplied' : 'See transcript metadata'),
    '- **Export generated:** ' + (isConversation ? input.exportedAt || 'Not supplied' : 'Not supplied'),
    '',
    render('User decisions (explicit wording only)', buckets.decisions),
    render('User requirements & constraints', buckets.constraints),
    render('User feature ideas (not automatically approved)', buckets.ideas),
    render('Assistant proposals (not automatically approved)', buckets.proposals),
    render('Progress statements (claims; verify in repository)', buckets.progress),
    render('Open questions, blockers & dependencies', buckets.open),
    render('User action requests (chronological; not prioritised)', buckets.actions),
    '## Relevant files & repositories',
    '',
    files.length || repos.length ? [...files, ...repos].map(value => '- ' + value).join('\n') : '_No file paths or repository URLs detected._',
    '',
    '## Receiving-agent instructions',
    '',
    '1. Treat the latest user request above as the immediate task, while preserving earlier requirements that have not been superseded.',
    '2. Read the transcript when exact wording, chronology, code, attachments, or conflicting statements matter.',
    '3. Inspect the current repository, branch, working tree, and documentation before editing. This handoff is not a live repository snapshot.',
    '4. Treat progress statements as unverified claims until checked. Words such as “working”, “tested”, “deployed”, and “verified” are not evidence by themselves.',
    '5. Treat assistant proposals and user feature ideas as suggestions unless the user explicitly accepts them.',
    '6. Preserve user changes and working state. Avoid destructive resets, broad cleanup, unrelated refactors, and repeating completed work.',
    '7. Continue directly where tools permit. Make reversible decisions autonomously; ask only when a consequential ambiguity blocks safe progress.',
    '8. Run focused tests and report exact changes, commands and results, verified behaviour, and remaining uncertainty.',
    '',
    '## Acceptance criteria',
    '',
    '_Derive testable criteria from the user requests and constraints above. Do not treat assistant proposals as requirements or claim completion for untested behaviour._',
    '',
    '## Source of truth & limitations',
    '',
    '- The full transcript below is the source record.',
    '- This brief does not establish current code state, resolve contradictions, interpret images/attachments, or prove tests and deployments.',
    '- Inspect linked repositories and confirm important attachments are available before relying on them.',
    ''
  ].join('\n');
}

// ---------- extractive intelligence report (no invention, no network) ----------

const DECISION_RE = /\b(decided|decision|agreed|chose|approved|rejected|dropped|we will|going with|final choice)\b/i;
const OPEN_RE = /\b(todo|next steps?|pending|remaining|not built|blocked|unfinished|open question|deferred|needs? (?:a |to )?)\b/i;
const NEXT_RE = /\b(next steps?|action item|follow[- ]?up|we should|you should|must|implement)\b/i;
const FILE_RE = /\b(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:m?js|jsx|ts|tsx|py|md|json|ya?ml|rs|go|sh|sql|html|css)\b/g;
const REPO_RE = /github\.com\/[\w.-]+\/[\w.-]+/gi;

function bucketLine(line) {
  const clean = stripMd(line);
  return clean.length > 4 && clean.length < 320 ? clean : '';
}

function buildIntelligenceReport(input, titleHint = '') {
  const text = typeof input === 'string' ? input : renderMarkdown(input);
  const title = titleHint || (typeof input === 'string'
    ? (text.match(/^#\s+(.+)$/m)?.[1] || 'Conversation')
    : (input.title || 'Conversation'));
  const buckets = { decisions: [], open: [], next: [], files: new Set(), repos: new Set(), code: [] };
  let context = 'Message';
  let fence = null;
  const seen = new Set();

  for (const line of text.split('\n')) {
    const heading = line.match(/^##\s+(\d+)\.\s+(.+)$/);
    if (heading) context = `${heading[1]}. ${stripMd(heading[2])}`;
    const fenceOpen = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fenceOpen && !fence) {
      fence = { char: fenceOpen[1][0], length: fenceOpen[1].length, lines: [line], lang: fenceOpen[2].trim() };
      continue;
    }
    if (fence) {
      fence.lines.push(line);
      if (isFenceLine(line, fence.char, fence.length)) {
        buckets.code.push({ lang: fence.lang || 'text', count: fence.lines.length - 2, context, first: stripMd(fence.lines[1] || '') });
        fence = null;
      }
      continue;
    }
    const clean = bucketLine(line);
    if (!clean) continue;
    const add = (key, value = clean) => {
      const id = key + ':' + value;
      if (seen.has(id)) return;
      seen.add(id);
      buckets[key].push({ value, context });
    };
    if (DECISION_RE.test(clean)) add('decisions');
    if (OPEN_RE.test(clean)) add('open');
    if (NEXT_RE.test(clean)) add('next');
    for (const match of clean.matchAll(FILE_RE)) buckets.files.add(match[0]);
    for (const match of clean.matchAll(REPO_RE)) buckets.repos.add(match[0]);
  }

  const section = (name, items) => {
    if (!items.length) return `## ${name}\n\n_None detected._\n`;
    return `## ${name}\n\n` + items.slice(0, 15).map(i => `- ${i.value} _(from ${i.context})_`).join('\n') + '\n';
  };
  const parts = [
    `# Intelligence Report — ${stripMd(title)}`,
    '',
    '> Extracted from the conversation by keyword and structure heuristics. No facts were added.',
    '> Verify each item against the original conversation before acting on it.',
    '',
    section('Decisions & conclusions', buckets.decisions),
    section('Unfinished / blocked', buckets.open),
    section('Next steps & actions', buckets.next),
    '## Files & repositories mentioned\n',
    buckets.files.size || buckets.repos.size
      ? [...buckets.files].slice(0, 30).map(f => '- `' + f + '`').join('\n') +
        (buckets.repos.size ? '\n\n' + [...buckets.repos].slice(0, 15).map(r => '- ' + r).join('\n') : '') + '\n'
      : '_None detected._\n',
    '## Preserved code references\n',
    buckets.code.length
      ? buckets.code.slice(0, 15).map(c => `- \`${c.lang}\`, ${c.count} lines (${c.context})${c.first ? ': ' + c.first.slice(0, 100) : ''}`).join('\n') + '\n'
      : '_None detected._\n'
  ];
  return parts.join('\n');
}

function buildEditorialPrompt(input) {
  const text = typeof input === 'string' ? input : renderMarkdown(input);
  return [
    '# ChatVault editorial enhancement prompt',
    '',
    'Paste this whole document into an AI assistant. It is a formatting request, not a rewriting request.',
    '',
    '## Instructions',
    '',
    '- Produce an **Intelligence Report** from the conversation below.',
    '- Do NOT invent facts, decisions, files, dates or code. Every claim must be traceable to the original text.',
    '- Keep the original message order and all technical content intact in the archive section.',
    '- Use sections: Overview, Decisions, Implemented, Unfinished/Blocked, Files & repositories, Next steps for the next agent, Code worth preserving.',
    '- Quote or cite the message number for each extracted item.',
    '- If information is missing, write “Not stated” instead of guessing.',
    '- Keep the original export verbatim under a section titled “Original conversation”.',
    '',
    '## Conversation',
    '',
    '~~~~markdown',
    text.trim(),
    '~~~~'
  ].join('\n');
}

/* ===== site/extract-browser.js ===== */
// Browser-side extraction adapters.
// ChatGPT uses its structured backend response (the path that produced the first successful export).
// Every other platform uses layered DOM selectors with a generic heuristic fallback.
// ESM for the web app; the userscript build strips imports/exports and inlines this file.


const DOM_PLATFORMS = [
  {
    id: 'devin', hosts: ['app.devin.ai'], label: 'Devin',
    selectors: ['[data-testid="transcript-initial-user-message"]', '[data-testid="transcript-user-message"]', '[data-testid="transcript-agent-message"]']
  },
  {
    id: 'claude', hosts: ['claude.ai'], label: 'Claude',
    selectors: ['[data-testid="user-message"]', '[data-testid="assistant-message"]', '.font-claude-response', '[data-message-author-role]']
  },
  {
    id: 'gemini', hosts: ['gemini.google.com', 'g.co'], label: 'Gemini',
    selectors: ['.user-query-bubble-with-background', '.model-response-text', '[data-test-id="user-message"]', 'message-content']
  },
  {
    id: 'grok', hosts: ['grok.com', 'x.com'], label: 'Grok',
    selectors: ['[data-testid^="message"]', '.message-content', '[data-message-author-role]']
  },
  {
    id: 'deepseek', hosts: ['chat.deepseek.com'], label: 'DeepSeek',
    selectors: ['[data-testid^="message"]', '.ds-markdown', '[data-message-author-role]']
  },
  {
    id: 'perplexity', hosts: ['perplexity.ai'], label: 'Perplexity',
    selectors: ['[data-testid^="message"]', '.prose', '[data-message-author-role]']
  },
  {
    id: 'copilot', hosts: ['copilot.microsoft.com', 'bing.com'], label: 'Copilot',
    selectors: ['[data-content="user-message"]', '[class*="response"]', '[data-message-author-role]']
  },
  {
    id: 'chatgpt', hosts: ['chatgpt.com', 'chat.openai.com'], label: 'ChatGPT',
    selectors: ['[data-message-author-role]', '[data-testid^="conversation-turn-"]', '[aria-label*="message from"]']
  }
];

function detectPagePlatform() {
  const host = (typeof location !== 'undefined' ? location.hostname : '').toLowerCase();
  return DOM_PLATFORMS.find(p => p.hosts.some(h => host === h || host.endsWith('.' + h))) ||
    { id: 'generic', label: 'Chat', selectors: ['article', '[role="article"]', '[data-testid*="message"]'] };
}

function imageSrc(img) {
  return img?.currentSrc || img?.src || img?.getAttribute?.('src') || '';
}

// True for pictures that belong to the conversation, false for avatars, favicons and UI icons.
function isContentImage(img) {
  const src = imageSrc(img);
  if (!src) return false;
  const hint = `${img.getAttribute?.('class') || ''} ${img.getAttribute?.('data-test-id') || ''}`;
  if (/avatar|favicon|icon|emoji|logo|profile/i.test(hint)) return false;
  if (/favicon|googleusercontent\.com\/(a|ogw)\/|gstatic\.com\/.*\/(icons?|images\/branding)\//i.test(src)) return false;
  const width = img.clientWidth || img.naturalWidth || img.width || 0;
  const height = img.clientHeight || img.naturalHeight || img.height || 0;
  return !(width && height && Math.max(width, height) < 48);
}

// Page chrome and the message composer: images in here are not part of the chat.
const NOT_CHAT = 'nav, aside, header, footer, form, [role="navigation"], [role="banner"], [role="dialog"], [contenteditable="true"], bard-sidenav, input-area-v2, #cv3-toolbar';
const TURN = 'user-query, model-response, [data-testid^="conversation-turn"], [data-message-author-role], article';

function collectPageImages(root = document) {
  const scope = detectPagePlatform().id === 'devin'
    ? devinTranscript(root, devinSessionId(new URL(location.href)))
    : root.querySelector('main') || root.body || root;
  if (!scope) return [];
  return Array.from(scope.querySelectorAll('img')).filter(img => isContentImage(img) && !img.closest(NOT_CHAT));
}

function nodeToMarkdown(node) {
  if (!node) return '';
  if (node.nodeType === 3) return String(node.textContent || '').replace(/\u00a0/g, ' ');
  if (node.nodeType !== 1) return '';
  const tag = node.tagName.toLowerCase();
  // Chat sites wrap pictures in buttons, so keep a button's images and drop its labels.
  if (tag === 'button') return Array.from(node.querySelectorAll('img')).map(nodeToMarkdown).join('');
  if (['svg', 'script', 'style', 'textarea', 'input', 'nav', 'footer'].includes(tag)) return '';
  if (tag === 'br') return '\n';
  const children = () => Array.from(node.childNodes).map(nodeToMarkdown).join('');
  if (tag === 'pre') {
    const code = node.querySelector('code');
    const language = code?.className?.match(/language-([\w+-]+)/)?.[1] || '';
    const source = (code || node).textContent.replace(/\n+$/, '');
    return `\n\n\`\`\`${language}\n${source}\n\`\`\`\n\n`;
  }
  if (tag === 'code') return '`' + node.textContent.replace(/`/g, '\\`') + '`';
  if (/^h[1-6]$/.test(tag)) return '\n\n' + '#'.repeat(Number(tag[1])) + ' ' + children() + '\n\n';
  if (tag === 'strong' || tag === 'b') return `**${children()}**`;
  if (tag === 'em' || tag === 'i') return `*${children()}*`;
  if (tag === 'a') {
    const href = node.getAttribute('href');
    const label = children().trim();
    if (label.startsWith('![')) return label;
    return href ? `[${label || href}](${href})` : label;
  }
  if (tag === 'img') return isContentImage(node) ? `\n\n${imageMarkdown(imageSrc(node), node.alt)}\n\n` : '';
  if (tag === 'li') return '- ' + children().trim() + '\n';
  if (tag === 'ul' || tag === 'ol') return '\n' + children() + '\n';
  if (tag === 'blockquote') return '\n' + children().trim().split('\n').map(l => '> ' + l).join('\n') + '\n';
  if (tag === 'tr') return '| ' + Array.from(node.children).map(nodeToMarkdown).join(' | ') + ' |\n';
  if (tag === 'td' || tag === 'th') return children();
  if (tag === 'table') return '\n\n' + children() + '\n';
  if (['p', 'div', 'section', 'article'].includes(tag)) return '\n\n' + children() + '\n\n';
  return children();
}

function roleFromNode(node) {
  const direct = node.getAttribute?.('data-message-author-role') || node.getAttribute?.('data-role');
  if (direct) return direct.toLowerCase();
  // Gemini and ChatGPT mark the whole turn, not every element inside it.
  if (node.closest?.('user-query, [data-turn="user"]')) return 'user';
  if (node.closest?.('model-response, [data-turn="assistant"]')) return 'assistant';
  const owner = node.closest?.('[data-message-author-role]');
  if (owner) return owner.getAttribute('data-message-author-role').toLowerCase();
  const aria = node.getAttribute?.('aria-label') || '';
  const match = aria.match(/message from (user|assistant|model|human)/i);
  if (match) return match[1].toLowerCase();
  const testid = node.getAttribute?.('data-testid') || '';
  if (/user/i.test(testid)) return 'user';
  if (/assistant|response|model|bot/i.test(testid)) return 'assistant';
  const cls = String(node.className || '');
  if (/user-query|user-message|human/i.test(cls)) return 'user';
  if (/assistant|model-response|claude-response|ds-markdown/i.test(cls)) return 'assistant';
  return null;
}

const documentOrder = (a, b) => (a.compareDocumentPosition(b) & 4 ? -1 : 1);

function extractFromDOM(root = document, platform = detectPagePlatform()) {
  const matched = new Set();
  for (const selector of platform.selectors) {
    for (const el of root.querySelectorAll(selector)) matched.add(el);
  }
  // A match holding both sides of the chat is a list wrapper; a match inside another is a repeat.
  const single = [...matched].filter(node => new Set(
    [...matched].filter(other => other !== node && node.contains(other)).map(roleFromNode).filter(Boolean)
  ).size < 2);
  const nodes = single.filter(node => !single.some(other => other !== node && other.contains(node)));
  if (!nodes.length) return [];
  const images = collectPageImages(root).filter(img => !nodes.some(node => node.contains(img)));
  const items = [...nodes, ...images]
    .map(el => ({ el, loose: !nodes.includes(el) }))
    .sort((a, b) => documentOrder(a.el, b.el));

  const messages = [];
  let waiting = [];
  let textCount = 0;
  // Pictures with no text of their own side become a message of their own.
  const flush = list => {
    for (const image of list) {
      const last = messages[messages.length - 1];
      if (last && image.turn && last.turn === image.turn) last.parts.push(image.text);
      else messages.push({ role: image.role || 'assistant', turn: image.turn, parts: [image.text] });
    }
  };
  for (const { el, loose } of items) {
    const turn = el.closest?.(TURN) || null;
    let role = roleFromNode(el);
    if (loose) {
      const image = { role, turn, text: imageMarkdown(imageSrc(el), el.alt) };
      const last = messages[messages.length - 1];
      if (last && (turn ? last.turn === turn : role && last.role === role)) last.parts.push(image.text);
      else waiting.push(image);
      continue;
    }
    if (!role) {
      const inner = el.querySelector('[data-message-author-role], [data-testid*="user-message"], .model-response-text');
      role = inner ? roleFromNode(inner) : null;
    }
    // Alternating heuristic for generic chats without role markers.
    if (!role) role = textCount % 2 === 0 ? 'user' : 'assistant';
    const text = nodeToMarkdown(el).trim();
    if (!text) continue;
    textCount++;
    const mine = [];
    const others = [];
    for (const image of waiting) {
      if (image.turn && image.turn === turn) mine.push(image.text);
      else if (image.turn || (image.role && image.role !== role)) others.push(image);
      // No markers at all: uploads sit above the user's text, everything else follows a reply.
      else if (image.role || role === 'user' || !messages.length) mine.push(image.text);
      else messages[messages.length - 1].parts.push(image.text);
    }
    waiting = [];
    flush(others);
    messages.push({ id: el.getAttribute?.('data-message-id'), role, turn, parts: [...mine, text] });
  }
  flush(waiting);

  return normalizeMessages(messages.map((message, i) => ({
    id: message.id || `dom-${i}`,
    role: message.role === 'human' ? 'user' : message.role === 'model' ? 'assistant' : message.role,
    content: [{ type: 'text', text: [...new Set(message.parts)].join('\n\n') }]
  })));
}

// Devin's transcript is virtualized. The stable row keys and author markers
// below are present in the signed-in session UI; do not scrape the workspace/sidebar.
const DEVIN_TRANSCRIPT = '[data-scroll-restoration-id^="transcript-"]';
const DEVIN_ROW = '[data-transcript-row-key]';
const DEVIN_MESSAGE = '[data-message-author]';
function devinTranscript(root, id) {
  // The main transcript has its session identity in the scroll restoration attribute.
  const scope = root.querySelector('[data-workspace-region="session"]') || root;
  return [...scope.querySelectorAll(DEVIN_TRANSCRIPT)].find(el =>
    el.getAttribute('data-scroll-restoration-id') === 'transcript-devin-' + id) ||
    scope.querySelector(DEVIN_TRANSCRIPT);
}
const DEVIN_CHROME = '[data-find-exclude], [data-quote-exclude], [data-avoid-text], [data-chat-gutter-timestamp], [role="toolbar"], [aria-hidden="true"], .sr-only';

function devinMessageMarkdown(node, root) {
  const clone = node.cloneNode(true);
  // Preserve resolved URLs on detached clones (especially on imported pages).
  for (const [i, img] of [...clone.querySelectorAll('img')].entries()) {
    const original = node.querySelectorAll('img')[i];
    if (original && isContentImage(original)) {
      img.removeAttribute('srcset');
      img.removeAttribute('sizes');
      img.setAttribute('src', imageSrc(original));
    } else img.remove();
  }
  clone.querySelectorAll(DEVIN_CHROME).forEach(el => el.remove());
  for (const a of clone.querySelectorAll('a[href]')) {
    try { a.setAttribute('href', new URL(a.getAttribute('href'), root.baseURI).href); } catch {}
  }
  // Devin shows downloadable artifacts as filename buttons. Keep the filename and
  // use the real session attachment link if it is currently available in the UI.
  const links = [...root.querySelectorAll('[data-workspace-region="artifacts"] a[href]')];
  for (const button of clone.querySelectorAll('button')) {
    const name = button.textContent.trim();
    if (!/^[^\r\n<>]{1,180}\.[A-Za-z0-9]{1,12}$/.test(name)) continue;
    const link = links.find(a => {
      try { return decodeURIComponent(new URL(a.href).pathname).endsWith('/tab/attachment:' + name); }
      catch { return false; }
    });
    const replacement = root.createElement('span');
    replacement.textContent = link ? `[Attachment: ${name}](${link.href})` : `[Attachment: ${name}]`;
    button.replaceWith(replacement);
  }
  return nodeToMarkdown(clone).trim();
}

function readDevinRows(transcript, root = document) {
  const rows = [];
  for (const row of transcript.querySelectorAll(DEVIN_ROW)) {
    const id = row.getAttribute('data-transcript-row-key');
    if (!id) continue;
    const message = row.querySelector(DEVIN_MESSAGE);
    let role, content;
    if (message) {
      const author = message.getAttribute('data-message-author');
      if (author !== 'user' && author !== 'devin' && author !== 'assistant') continue;
      role = author === 'user' ? 'user' : 'assistant';
      content = devinMessageMarkdown(message, root);
    } else {
      const event = row.querySelector('[data-testid="transcript-worklog-row"], [data-testid="transcript-memory-drive-synced"]');
      const isGroup = id.startsWith('work_group:');
      if (!event && !isGroup) continue; // e.g. the first-session onboarding banner
      role = 'tool';
      const summary = isGroup ? row.querySelector('button')?.textContent.trim() : '';
      content = [summary, devinMessageMarkdown(event || row, root)].filter(Boolean).join('\n\n');
    }
    if (!content) continue;
    const millis = Number(row.getAttribute('data-timestamp') || message?.getAttribute('data-message-ts'));
    const timestamp = millis > 0 && Number.isFinite(millis) ? new Date(millis).toISOString() : null;
    rows.push({ id, role, timestamp, content: [{ type: 'text', text: content }] });
  }
  return rows;
}

// Collect overlapping viewports, dedupe by Devin's stable row ID, then restore
// the user's original scroll position. Bound the scan; explicitly flag partial exports.
async function collectDevinRows(transcript, root = document, {
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
  maxSteps = 280, onProgress = () => {}
} = {}) {
  const originalTop = transcript.scrollTop;
  const seen = new Map();
  let complete = false;
  const capture = () => {
    for (const row of readDevinRows(transcript, root)) seen.set(row.id, row);
    onProgress(seen.size);
  };
  try {
    // Jump up first and allow older pages to be prepended before scanning down.
    let stable = 0, previous = '';
    for (let attempt = 0; attempt < 12 && stable < 2; attempt++) {
      transcript.scrollTop = 0;
      await wait(220);
      capture();
      const signature = transcript.scrollHeight + ':' + transcript.querySelector(DEVIN_ROW)?.getAttribute('data-transcript-row-key');
      stable = signature === previous && transcript.scrollTop < 2 ? stable + 1 : 0;
      previous = signature;
    }
    const reachedStart = stable >= 2;
    let bottom = 0;
    for (let step = 0; step < maxSteps; step++) {
      capture();
      const limit = Math.max(0, transcript.scrollHeight - transcript.clientHeight);
      if (transcript.scrollTop >= limit - 2) {
        if (++bottom >= 3) { complete = reachedStart; break; }
      } else bottom = 0;
      transcript.scrollTop = Math.min(limit, transcript.scrollTop + Math.max(100, Math.floor(transcript.clientHeight * 0.7)));
      await wait(180);
    }
  } finally {
    transcript.scrollTop = originalTop;
  }
  // Older rows can be prepended while loading. All current Devin rows expose a timestamp.
  const messages = [...seen.values()].sort((a, b) =>
    a.timestamp && b.timestamp ? a.timestamp.localeCompare(b.timestamp) : 0);
  return { messages, complete };
}

// ---- ChatGPT structured backend path (verified working against /c/ conversations) ----

function getChatRoute() {
  const path = location.pathname;
  const share = path.match(/\/share\/([^/]+)/);
  if (share) return { type: 'share', id: decodeURIComponent(share[1]) };
  const conversation = path.match(/\/c\/([^/]+)/);
  if (conversation) return { type: 'conversation', id: decodeURIComponent(conversation[1]) };
  return null;
}

async function getSessionToken() {
  try {
    const response = await fetch('/api/auth/session', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!response.ok) return null;
    const session = await response.json();
    return session.accessToken || session.access_token || null;
  } catch { return null; }
}

async function fetchChatBackend(route) {
  const token = await getSessionToken();
  const endpoint = route.type === 'share'
    ? `/backend-api/share/${encodeURIComponent(route.id)}`
    : `/backend-api/conversation/${encodeURIComponent(route.id)}`;
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(endpoint, { method: 'GET', credentials: 'same-origin', headers, signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`ChatGPT API returned HTTP ${response.status}`);
  return response.json();
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function findConversationObject(root) {
  const queue = [root];
  const visited = new WeakSet();
  while (queue.length) {
    const current = queue.shift();
    if (!isObject(current) && !Array.isArray(current)) continue;
    if (visited.has(current)) continue;
    visited.add(current);
    if (isObject(current.mapping) || Array.isArray(current.linear_conversation) || Array.isArray(current.messages)) return current;
    const values = Array.isArray(current) ? current : Object.values(current);
    for (const value of values) if (isObject(value) || Array.isArray(value)) queue.push(value);
  }
  throw new Error('Conversation structure not found in the API response.');
}

function getRawMessages(conversation) {
  const mapping = isObject(conversation.mapping) ? conversation.mapping : {};
  const sequence = conversation.linear_conversation;
  if (Array.isArray(sequence) && sequence.length) {
    const messages = [];
    for (const entry of sequence) {
      if (!isObject(entry)) continue;
      let message = entry.message;
      if (!message && entry.id && mapping[entry.id]) message = mapping[entry.id].message;
      if (!message && entry.author) message = entry;
      if (isObject(message)) messages.push(message);
    }
    if (messages.length) return messages;
  }
  if (Array.isArray(conversation.messages)) return conversation.messages.filter(isObject);
  const currentId = conversation.current_node || conversation.current_node_id;
  if (currentId && mapping[currentId]) {
    const path = [];
    const seen = new Set();
    let id = currentId;
    while (id && mapping[id] && !seen.has(id)) {
      seen.add(id);
      if (mapping[id].message) path.unshift(mapping[id].message);
      id = mapping[id].parent || null;
    }
    if (path.length) return path;
  }
  return Object.values(mapping)
    .filter(node => isObject(node) && isObject(node.message) && !node.message?.metadata?.is_visually_hidden_from_conversation)
    .sort((a, b) => Number(a.message.create_time || 0) - Number(b.message.create_time || 0))
    .map(node => node.message);
}

function renderPart(part) {
  if (typeof part === 'string') return part;
  if (!isObject(part)) return '';
  if (typeof part.text === 'string') return part.text;
  if (typeof part.code === 'string') return `\n\`\`\`${part.language || ''}\n${part.code}\n\`\`\`\n`;
  if (part.type === 'image' || part.image_url || part.asset_pointer) {
    const url = (typeof part.image_url === 'string' ? part.image_url : part.image_url?.url) || part.asset_pointer;
    return url ? imageMarkdown(url, 'Image') : '[Image attachment]';
  }
  if (part.type === 'file' || part.filename) return `[Attachment: ${part.filename || part.name || 'File'}]`;
  if (typeof part.content === 'string') return part.content;
  return '';
}

function getMessageText(message) {
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!isObject(content)) return '';
  if (typeof content.text === 'string') return content.text;
  const parts = content.parts || content.content || [];
  return Array.isArray(parts) ? parts.map(renderPart).filter(Boolean).join('\n\n') : '';
}

function normalizeChatMessages(rawMessages) {
  const result = [];
  const seen = new Set();
  for (const message of rawMessages || []) {
    if (!isObject(message)) continue;
    const role = message.author?.role || message.role;
    if (!['user', 'assistant', 'tool', 'system'].includes(role)) continue;
    if (message.metadata?.is_visually_hidden_from_conversation) continue;
    const content = getMessageText(message).trim();
    if (!content) continue;
    const id = message.id || `${role}:${content.slice(0, 100)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const timestamp = message.create_time;
    result.push({
      id, role,
      content: [{ type: 'text', text: content }],
      timestamp: timestamp ? new Date(Number(timestamp) * 1000).toISOString() : null
    });
  }
  return result;
}

async function collectCurrentConversation() {
  const platform = detectPagePlatform();
  let messages = [];
  let conversation = null;
  let method = 'Rendered page DOM';
  const warnings = [];

  if (platform.id === 'devin') {
    const id = devinSessionId(new URL(location.href));
    if (!id) throw new Error('Open a Devin session first (app.devin.ai/sessions/…).');
    let transcript;
    for (let attempt = 0; attempt < 16; attempt++) {
      transcript = devinTranscript(document, id);
      if (transcript?.querySelector(DEVIN_ROW)) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (!transcript?.querySelector(DEVIN_ROW)) throw new Error('No Devin transcript found. Open the session and wait for its messages to load.');
    const scan = await collectDevinRows(transcript);
    if (devinSessionId(new URL(location.href)) !== id || !transcript.isConnected) {
      throw new Error('The Devin session changed during export. Open the intended session and retry.');
    }
    if (!scan.messages.some(m => m.role === 'user' || m.role === 'assistant')) {
      throw new Error('No Devin chat messages found in this session.');
    }
    if (!scan.complete) warnings.push('The Devin history scan reached its safety limit. Some messages may be missing; retry after scrolling to the start.');
    warnings.push('Only chat messages, visible work summaries and rendered attachments are included; unopened files and collapsed tool details are not downloaded.');
    return toConversation({
      id, title: document.title.replace(/\s*[-|–—]\s*Devin\s*$/i, '').trim() || 'Devin session',
      source: location.href, messages: scan.messages, platform: 'devin',
      method: 'Devin session transcript', warnings
    });
  }

  if (platform.id === 'chatgpt') {
    const route = getChatRoute();
    if (route) {
      try {
        const data = await fetchChatBackend(route);
        conversation = findConversationObject(data);
        messages = normalizeChatMessages(getRawMessages(conversation));
        if (messages.length) method = 'ChatGPT backend data';
      } catch (error) {
        warnings.push(`ChatGPT backend extraction failed (${error.message}); used page DOM fallback.`);
        console.warn('[ChatVault] backend extraction failed:', error);
      }
    }
  }
  if (!messages.length) messages = extractFromDOM(document, platform);
  if (!messages.length) {
    const diagnostics = {
      url: location.href,
      platform: platform.id,
      roleNodes: document.querySelectorAll('[data-message-author-role]').length,
      turns: document.querySelectorAll('[data-testid^="conversation-turn"]').length
    };
    console.error('[ChatVault] extraction diagnostics:', diagnostics);
    throw new Error('No messages found. Let the page finish loading, then try again. Check the browser console for [ChatVault] diagnostics.');
  }
  const title = conversation?.title ||
    document.title.replace(/\s*[-|]\s*(ChatGPT|Claude|Gemini|Grok|DeepSeek).*$/i, '').trim() ||
    'Conversation';
  return toConversation({
    id: conversation?.id || getChatRoute()?.id || 'current-page',
    title,
    source: location.href,
    messages,
    platform: platform.id,
    method,
    warnings
  });
}

/* ===== site/images.js ===== */
// Browser-side image loading: turns the image URLs in a conversation into real bytes.
// Used by the userscript, which can reach cross-origin hosts through GM_xmlhttpRequest.


function sniffImage(bytes) {
  const ascii = (from, to) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes[0] === 0x89 && ascii(1, 4) === 'PNG') return { mime: 'image/png', ext: 'png' };
  if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return { mime: 'image/jpeg', ext: 'jpg' };
  if (ascii(0, 4) === 'GIF8') return { mime: 'image/gif', ext: 'gif' };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  if (ascii(4, 8) === 'ftyp' && /^avi[fs]$/.test(ascii(8, 12))) return { mime: 'image/avif', ext: 'avif' };
  if (/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(ascii(0, 200))) return { mime: 'image/svg+xml', ext: 'svg' };
  return null;
}

function bytesToDataUrl(bytes, mime) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(binary)}`;
}

function dataUrlBytes(url) {
  const comma = url.indexOf(',');
  const body = url.slice(comma + 1);
  if (!/;base64$/i.test(url.slice(0, comma))) return new TextEncoder().encode(decodeURIComponent(body));
  return Uint8Array.from(atob(body), ch => ch.charCodeAt(0));
}

async function fetchBytes(url, options) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000), ...options });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

// Tampermonkey's request is not bound by the page's CORS or content security policy.
function extensionBytes(url) {
  return new Promise((resolve, reject) => {
    GM_xmlhttpRequest({
      method: 'GET', url, responseType: 'arraybuffer', timeout: 30000,
      onload: r => (r.status >= 200 && r.status < 300 && r.response
        ? resolve(new Uint8Array(r.response)) : reject(new Error(`HTTP ${r.status}`))),
      onerror: () => reject(new Error('request failed')),
      ontimeout: () => reject(new Error('request timed out'))
    });
  });
}

const pageImage = test => Array.from(document.images).find(img => test(imageSrc(img)));

// Last resort: copy the already-rendered picture. Fails for cross-origin images.
async function renderedBytes(url) {
  const img = pageImage(src => src === url);
  if (!img?.naturalWidth) throw new Error('not rendered on the page');
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext('2d').drawImage(img, 0, 0);
  return dataUrlBytes(canvas.toDataURL('image/png'));
}

// ChatGPT's stored uploads and generated images are referenced by id, not by URL.
async function assetUrls(pointer) {
  const id = pointer.replace(/^[a-z-]+:\/\//i, '').split(/[?#]/)[0];
  const urls = [];
  const onPage = pageImage(src => src.includes(id));
  if (onPage) urls.push(imageSrc(onPage));
  const token = await getSessionToken();
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const route = getChatRoute();
  const query = route?.type === 'conversation' ? `?conversation_id=${encodeURIComponent(route.id)}&inline=false` : '';
  for (const endpoint of [`/backend-api/files/download/${encodeURIComponent(id)}${query}`,
    `/backend-api/files/${encodeURIComponent(id)}/download`]) {
    try {
      const response = await fetch(endpoint, { credentials: 'same-origin', headers, signal: AbortSignal.timeout(20000) });
      const link = response.ok && (await response.json()).download_url;
      if (link) { urls.push(new URL(link, location.href).href); break; }
    } catch {}
  }
  return urls;
}

// Google serves a resized preview; "=s0" asks for the original.
function candidates(url) {
  return /googleusercontent\.com\/.*=[swh]\d+[^/]*$/i.test(url) ? [url.replace(/=[^/=]*$/, '=s0'), url] : [url];
}

async function loadImage(url) {
  let urls = [url];
  if (/^(file-service|sediment):/i.test(url)) urls = await assetUrls(url);
  let lastError = new Error('no download link');
  for (const target of urls.flatMap(candidates)) {
    const attempts = [];
    if (/^data:/i.test(target)) attempts.push(async () => dataUrlBytes(target));
    else {
      if (/^https?:/i.test(target) && typeof GM_xmlhttpRequest === 'function') attempts.push(() => extensionBytes(target));
      attempts.push(() => fetchBytes(target), () => renderedBytes(target));
    }
    for (const attempt of attempts) {
      try {
        const bytes = await attempt();
        const type = sniffImage(bytes);
        if (!type) throw new Error('not an image');
        return { bytes, ...type, dataUrl: bytesToDataUrl(bytes, type.mime) };
      } catch (error) { lastError = error; }
    }
  }
  throw lastError;
}

async function loadImages(urls, onProgress = () => {}) {
  const images = new Map();
  const failed = [];
  for (const [i, url] of urls.entries()) {
    onProgress(i + 1, urls.length);
    try { images.set(url, await loadImage(url)); }
    catch (error) {
      failed.push(url);
      console.warn('[ChatVault] could not load image:', url.slice(0, 200), error.message);
    }
  }
  return { images, failed };
}

// The PDF writer embeds JPEG only. Adds { jpeg, width, height } to each entry it can decode.
async function addJpegData(images, maxSide = 1600) {
  for (const image of images.values()) {
    try {
      const bitmap = await createImageBitmap(new Blob([image.bytes], { type: image.mime }));
      const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      image.jpeg = dataUrlBytes(canvas.toDataURL('image/jpeg', 0.9));
      image.width = canvas.width;
      image.height = canvas.height;
    } catch (error) {
      console.warn('[ChatVault] could not convert an image for the PDF:', error.message);
    }
  }
}

/* ===== userscripts/chatvault-main.js ===== */
// ChatVault userscript UI. Inlined by scripts/build-userscript.mjs after the shared modules.
(() => {
  'use strict';
  if (window.__chatVaultV3Loaded) return;

  window.__chatVaultV3Loaded = true;
  const host = location.hostname.toLowerCase();
  const isChatVaultOrigin = location.hostname === 'chat-vault.pages.dev' ||
    location.hostname.endsWith('.chat-vault.pages.dev');
  const REQUEST_KEY = 'chatvault:browser-extract-request';
  const isExtractionTarget = (target, platform) =>
    platform.share.test(target.pathname) ||
    (platform.id === 'devin' && Boolean(devinSessionId(target))) ||
    (platform.id === 'chatgpt' && /^\/c\/[A-Za-z0-9_-]+\/?$/.test(target.pathname));
  const RESULT_KEY = 'chatvault:browser-extract-result';

  // ChatVault tab: queue extraction, then receive the result after same-tab return.
  if (isChatVaultOrigin) {
    if (typeof GM_addValueChangeListener !== 'function' || typeof GM_setValue !== 'function' ||
        typeof GM_getValue !== 'function') {
      console.warn('[ChatVault] Browser JSON handoff requires Tampermonkey GM storage permissions.');
      return;
    }
    const relayResult = result => {
      if (!result || !result.token) return;
      window.postMessage(Object.assign({ type: 'chatvault:browser-extract-result' }, result), location.origin);
      Promise.resolve(GM_setValue(RESULT_KEY, null)).catch(error =>
        console.warn('[ChatVault] Could not clear transfer result:', error));
    };
    GM_addValueChangeListener(RESULT_KEY, (_key, _oldValue, result) => relayResult(result));
    const returnToken = new URLSearchParams(location.hash.slice(1)).get('cv-return');
    if (returnToken) {
      Promise.resolve(GM_getValue(RESULT_KEY)).then(result => {
        if (result && result.token === returnToken) relayResult(result);
      }).catch(error => console.warn('[ChatVault] Could not read returned extraction:', error));
    }
    window.addEventListener('message', async event => {
      if (event.origin !== location.origin) return;
      const request = event.data;
      if (!request || request.type !== 'chatvault:browser-extract-request' ||
          typeof request.token !== 'string' || typeof request.url !== 'string' ||
          typeof request.returnUrl !== 'string') return;
      let target, returnTarget;
      try { target = new URL(request.url); returnTarget = new URL(request.returnUrl); } catch { return; }
      const platform = platformForHost(target.hostname);
      if (target.protocol !== 'https:' || target.username || target.password ||
          (target.port && target.port !== '443') || !platform ||
          !isExtractionTarget(target, platform) || returnTarget.origin !== location.origin ||
          new URLSearchParams(returnTarget.hash.slice(1)).get('cv-return') !== request.token) return;
      try {
        await Promise.resolve(GM_setValue(REQUEST_KEY, {
          token: request.token, url: target.href, returnUrl: returnTarget.href,
          expiresAt: Date.now() + 120000
        }));
        window.postMessage({ type: 'chatvault:browser-extract-started', token: request.token }, location.origin);
      } catch (error) {
        window.postMessage({
          type: 'chatvault:browser-extract-result', token: request.token,
          success: false, error: error && error.message || 'Could not queue browser extraction.'
        }, location.origin);
      }
    });
    return;
  }

  if (host === 'x.com' && !/grok/i.test(location.pathname)) return;
  if (host.endsWith('bing.com') && !/chat/i.test(location.pathname)) return;

  // Provider tab: match the requested public share and return a normalized conversation.
  if (typeof GM_addValueChangeListener === 'function' &&
      typeof GM_getValue === 'function' && typeof GM_setValue === 'function') {
    const processingRequests = new Set();
    async function processBrowserRequest(request) {
      if (!request || !request.token || !request.url || !request.returnUrl ||
          Number(request.expiresAt) < Date.now() || processingRequests.has(request.token)) return;
      let target, returnTarget;
      try { target = new URL(request.url); returnTarget = new URL(request.returnUrl); } catch { return; }
      const allowedReturnHost = returnTarget.hostname === 'chat-vault.pages.dev' ||
        returnTarget.hostname.endsWith('.chat-vault.pages.dev');
      const requestedPlatform = platformForHost(target.hostname);
      const pagePlatform = detectPagePlatform();
      const requestedId = requestedPlatform?.id === 'devin'
        ? devinSessionId(target) : target.pathname.split('/').filter(Boolean).pop();
      const pageId = requestedPlatform?.id === 'devin'
        ? devinSessionId(new URL(location.href)) : location.pathname.split('/').filter(Boolean).pop();
      if (!allowedReturnHost || returnTarget.protocol !== 'https:' ||
          new URLSearchParams(returnTarget.hash.slice(1)).get('cv-return') !== request.token ||
          !requestedPlatform || requestedPlatform.id !== pagePlatform.id ||
          !isExtractionTarget(target, requestedPlatform) || !requestedId || requestedId !== pageId) return;

      processingRequests.add(request.token);
      let result;
      try {
        await new Promise(resolve => setTimeout(resolve, 900));
        let conversation = null;
        let lastError = null;
        for (let attempt = 0; attempt < 8; attempt++) {
          try {
            const candidate = await collectCurrentConversation();
            if (candidate && Array.isArray(candidate.messages) && candidate.messages.length) {
              conversation = candidate;
              break;
            }
          } catch (error) { lastError = error; }
          if (attempt < 7) await new Promise(resolve => setTimeout(resolve, 850));
        }
        if (conversation && requestedPlatform.id === 'devin') {
          const urls = collectImageUrls(conversation);
          if (urls.length) {
            // Avoid making an image-heavy session wait beyond the GM handoff budget.
            if (urls.length > 12) throw new Error('This Devin session contains many images. Use the userscript ZIP export directly from Devin.');
            let timer;
            const { images, failed } = await Promise.race([
              loadImages(urls),
              new Promise((_, reject) => { timer = setTimeout(() =>
                reject(new Error('Image transfer timed out. Use ZIP export directly from Devin.')), 20000); })
            ]).finally(() => clearTimeout(timer));
            for (const message of conversation.messages) {
              for (const block of message.content) {
                if (block.type !== 'text') continue;
                block.text = replaceImages(block.text, ({ url, alt, match }) =>
                  images.has(url) ? imageMarkdown(images.get(url).dataUrl, alt) : match);
              }
            }
            if (failed.length) conversation.metadata.warnings.push(
              `${failed.length} Devin image(s) could not be downloaded. Export directly from the session for another attempt.`);
          }
        }
        result = conversation
          ? { token: request.token, success: true, conversation, sourceUrl: location.href }
          : { token: request.token, success: false, error: lastError && lastError.message || 'No conversation messages were found on the share page.' };
        if (JSON.stringify(result).length > 3000000) {
          result = { token: request.token, success: false,
            error: 'This conversation is too large for the automatic browser handoff. Use the userscript ZIP export and import its JSON file instead.' };
        }
      } catch (error) {
        result = { token: request.token, success: false,
          error: error && error.message || 'Browser extraction failed.' };
      }
      try {
        await Promise.resolve(GM_setValue(RESULT_KEY, result));
        await Promise.resolve(GM_setValue(REQUEST_KEY, null));
        location.replace(returnTarget.href);
      } catch (error) {
        console.error('[ChatVault] Could not complete same-tab return:', error);
      } finally {
        processingRequests.delete(request.token);
      }
    }
    GM_addValueChangeListener(REQUEST_KEY, (_key, _oldValue, request) => {
      // Devin imports are private and must be read only in the requesting tab
      // after the explicit navigation, not in another open session tab.
      if (request && detectPagePlatform().id !== 'devin') processBrowserRequest(request);
    });
    Promise.resolve(GM_getValue(REQUEST_KEY)).then(request => {
      if (request) processBrowserRequest(request);
    }).catch(error => console.warn('[ChatVault] Could not read extraction request:', error));
  }
  const PREFIX = '[ChatVault]';

  const style = document.createElement('style');
  style.id = 'chatvault-style';
  style.textContent = `
    #cv3-toolbar {
      position: fixed; top: 50%; right: 8px; transform: translateY(-50%);
      z-index: 2147483000; display: flex; flex-direction: column; align-items: stretch;
      gap: 7px; width: 176px; max-height: min(82vh, 680px); overflow: hidden;
      padding: 7px; border-radius: 15px;
      background: linear-gradient(145deg, rgba(19,48,43,.98), rgba(11,24,29,.97) 58%, rgba(30,25,49,.96));
      border: 1px solid rgba(73,220,181,.48);
      box-shadow: 0 12px 38px #000a, 0 0 22px rgba(0,220,165,.10), inset 0 1px rgba(255,255,255,.08);
      font-family: system-ui, sans-serif; backdrop-filter: blur(16px);
      transition: width .24s ease, padding .24s ease, border-radius .24s ease, box-shadow .24s ease;
    }
    #cv3-toolbar:hover { box-shadow: 0 14px 42px #000b, 0 0 28px rgba(0,220,165,.18), inset 0 1px rgba(255,255,255,.1); }
    #cv3-toggle {
      width: 100%; min-height: 38px; padding: 8px 9px; border-radius: 10px;
      border: 1px solid rgba(91,255,208,.72); background: linear-gradient(115deg, #12624f, #16866d 55%, #155d70);
      color: #d4fff2; font: 850 12px system-ui, sans-serif; cursor: pointer; white-space: nowrap;
      box-shadow: inset 0 1px rgba(255,255,255,.18), 0 3px 12px rgba(0,220,165,.16);
      transition: transform .18s ease, filter .18s ease, box-shadow .18s ease, border-color .18s ease;
    }
    #cv3-toggle:hover { transform: translateY(-2px); filter: brightness(1.18) saturate(1.12); border-color: #b4ffe9; box-shadow: 0 6px 18px rgba(0,220,165,.25), inset 0 1px rgba(255,255,255,.24); }
    #cv3-toggle:active { transform: translateY(0) scale(.98); }
    #cv3-actions { display:flex; flex-direction:column; flex-wrap:nowrap; gap:6px; width:100%; min-height:0; overflow-y:auto; overscroll-behavior:contain; scrollbar-width:thin; scrollbar-color:#4a9b83 transparent; }
    #cv3-toolbar.cv3-collapsed #cv3-actions { display:none; }
    #cv3-toolbar.cv3-collapsed { width:58px; padding:5px; border-radius:14px; background:linear-gradient(145deg,rgba(19,48,43,.98),rgba(22,35,47,.97)); }
    #cv3-toolbar.cv3-collapsed #cv3-toggle { min-height:42px; padding:7px 3px; font-size:13px; }
    #cv3-toolbar button {
      position:relative; isolation:isolate; flex:0 0 auto; width:100%; min-height:36px; padding:8px 9px;
      border-radius:9px; border:1px solid rgba(87,173,148,.45); background:linear-gradient(115deg,rgba(25,74,62,.98),rgba(21,58,61,.98));
      color:#a7ffe0; font:750 11px/1.4 system-ui,sans-serif; cursor:pointer; text-align:left; white-space:normal; overflow-wrap:anywhere;
      box-shadow:inset 0 1px rgba(255,255,255,.07),0 2px 7px rgba(0,0,0,.16);
      transition:transform .17s ease,background .2s ease,border-color .2s ease,color .2s ease,box-shadow .2s ease,filter .2s ease;
    }
    #cv3-toolbar button:hover:not(:disabled) { transform:translateX(-3px); filter:brightness(1.15) saturate(1.12); border-color:rgba(148,255,219,.9); color:#effff9; box-shadow:0 5px 16px rgba(0,0,0,.24),0 0 13px rgba(0,220,165,.14),inset 0 1px rgba(255,255,255,.14); }
    #cv3-toolbar button:active:not(:disabled) { transform:translateX(-1px) scale(.99); }
    #cv3-toolbar button:focus-visible { outline:2px solid #b8ffe9; outline-offset:2px; }
    #cv3-toolbar button:disabled { opacity:.58; cursor:wait; }
    #cv3-toolbar #cv3-zip { background:linear-gradient(110deg,#116b57,#087e75); border-color:#42e6b7; color:#d5fff1; }
    #cv3-toolbar #cv3-beautify { background:linear-gradient(110deg,#493276,#34275f 60%,#243f69); border-color:#b39cff; color:#eee5ff; }
    #cv3-toolbar #cv3-archive { background:linear-gradient(110deg,#17634d,#1a795e 55%,#176b73); border-color:#8bf0bd; color:#e2fff0; }
    #cv3-toolbar #cv3-handoff { background:linear-gradient(110deg,#49316f,#563b83 55%,#304f79); border-color:#c0a5ff; color:#f0e7ff; }
    #cv3-toolbar #cv3-handoff:hover:not(:disabled) { box-shadow:0 5px 18px rgba(137,100,255,.28),0 0 16px rgba(173,139,255,.2); border-color:#e2d3ff; }
    #cv3-status { position:relative; right:auto; top:auto; bottom:auto; transform:none; z-index:auto; width:100%; max-width:none; margin-top:2px; padding:9px 11px; border-radius:9px; background:linear-gradient(135deg,rgba(17,31,31,.98),rgba(17,24,39,.98)); border:1px solid rgba(76,200,163,.52); color:#b4ffe4; font:13px/1.5 system-ui,sans-serif; box-shadow:0 6px 18px #0007,0 0 12px rgba(0,220,165,.08); display:none; overflow-wrap:anywhere; }
    #cv3-toolbar.cv3-collapsed #cv3-status { display:none!important; }
    @media (prefers-reduced-motion:no-preference) {
      #cv3-toolbar:not(.cv3-collapsed) #cv3-handoff { animation:cv3-soft-pulse 4.5s ease-in-out infinite; }
      @keyframes cv3-soft-pulse { 0%,100% { box-shadow:inset 0 1px rgba(255,255,255,.07),0 2px 7px rgba(0,0,0,.16); } 50% { box-shadow:inset 0 1px rgba(255,255,255,.12),0 3px 13px rgba(137,100,255,.13); } }
    }
    @media (prefers-reduced-motion:reduce) { #cv3-toolbar,#cv3-toolbar button,#cv3-toggle { transition:none!important; animation:none!important; } }
    @media (max-width:700px) { #cv3-toolbar { right:5px; width:158px; } #cv3-status { right:172px; width:min(260px,calc(100vw - 190px)); } }
  `;
  document.head.appendChild(style);

  const toolbar = document.createElement('div');
  toolbar.id = 'cv3-toolbar';
  const toggleButton = document.createElement('button');
  toggleButton.id = 'cv3-toggle';
  toggleButton.type = 'button';
  toggleButton.setAttribute('aria-controls', 'cv3-actions');
  const actions = document.createElement('div');
  actions.id = 'cv3-actions';
  const statusBox = document.createElement('div');
  statusBox.id = 'cv3-status';
  document.body.append(toolbar);

  let statusTimer = null;
  function dismissStatus() {
    if (statusTimer !== null) clearTimeout(statusTimer);
    statusTimer = null;
    statusBox.style.display = 'none';
  }
  function status(message, error = false) {
    if (statusTimer !== null) clearTimeout(statusTimer);
    statusTimer = null;
    statusBox.textContent = message;
    statusBox.style.color = error ? '#ffaaaa' : '#9fffd9';
    // The notification belongs to the expanded toolbar. Never leave it floating
    // beside the page after the user collapses the ChatVault control.
    statusBox.style.display = collapsed ? 'none' : 'block';
    if (!collapsed) {
      statusTimer = setTimeout(() => {
        statusBox.style.display = 'none';
        statusTimer = null;
      }, 6500);
    }
    console[error ? 'error' : 'log'](PREFIX, message);
  }

  const buttons = {};
  for (const [key, label] of [
    ['beautify', '✨ BEAUTIFY'], ['md', '↓ MD'], ['pdf', '↓ PDF'],
    ['print', '🖨 PRINT'], ['html', '↓ HTML'], ['zip', '↓ ZIP'], ['images', '🖼 IMAGES ONLY']
  ]) {
    const button = document.createElement('button');
    button.id = 'cv3-' + key;
    button.textContent = label;
    if (key === 'zip') button.title = 'Markdown + PDF + HTML + JSON + images in one archive';
    if (key === 'images') button.title = 'Download just the pictures from this chat as a ZIP';
    buttons[key] = button;
    actions.appendChild(button);
  }

  const archiveButton = document.createElement('button');
  archiveButton.id = 'cv3-archive';
  archiveButton.type = 'button';
  archiveButton.textContent = '↗ ARCHIVE + BEAUTIFY';
  archiveButton.title = 'Create or reuse a ChatGPT share link, then import and beautify it in ChatVault';
  actions.insertBefore(archiveButton, actions.firstChild);
  if (detectPagePlatform().id !== 'chatgpt') archiveButton.hidden = true;

  const handoffButton = document.createElement('button');
  handoffButton.id = 'cv3-handoff';
  handoffButton.type = 'button';
  handoffButton.textContent = '⧉ COPY AGENT HANDOFF';
  handoffButton.title = 'Generate the structured agent handoff and copy it to your clipboard';
  actions.insertBefore(handoffButton, archiveButton);

  const COLLAPSE_KEY = 'chatvault:toolbar-collapsed';
  let collapsed = true;
  try {
    const saved = localStorage.getItem(COLLAPSE_KEY);
    if (saved === '0') collapsed = false;
  } catch {}
  function setCollapsed(next) {
    collapsed = Boolean(next);
    if (collapsed) dismissStatus();
    toolbar.classList.toggle('cv3-collapsed', collapsed);
    toggleButton.textContent = collapsed ? '🔓📜 CV +' : '🔓📜 CV −';
    toggleButton.title = collapsed ? 'Expand ChatVault tools' : 'Collapse ChatVault tools';
    toggleButton.setAttribute('aria-expanded', String(!collapsed));
    try { localStorage.setItem(COLLAPSE_KEY, collapsed ? '1' : '0'); } catch {}
  }
  toggleButton.addEventListener('click', () => setCollapsed(!collapsed));
  toolbar.append(toggleButton, actions, statusBox);
  setCollapsed(collapsed);

  const CHATVAULT_HOME = 'https://chat-vault.pages.dev/';
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  function visibleElement(element) {
    return !!(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
  }
  function readShareUrl() {
    const candidates = [...document.querySelectorAll('[role="dialog"] a[href], [role="dialog"] input, [role="dialog"] textarea')];
    for (const element of candidates) {
      const value = element.href || element.value || element.getAttribute('value') || '';
      try {
        const url = new URL(value, location.href);
        if (url.protocol === 'https:' && /(^|\.)chatgpt\.com$/.test(url.hostname) &&
            /^\/share\/[A-Za-z0-9_-]+/.test(url.pathname)) return url.href;
      } catch {}
    }
    return '';
  }
  async function waitForShareUrl(timeout = 18000) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const link = readShareUrl();
      if (link) return link;
      await sleep(250);
    }
    return '';
  }
  function findShareAction(labels) {
    const buttons = [...document.querySelectorAll('[role="dialog"] button, [role="dialog"] [role="button"], button')].filter(visibleElement);
    return buttons.find(button => {
      const label = [button.innerText, button.textContent, button.getAttribute('aria-label'),
        button.getAttribute('data-testid'), button.title].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
      return labels.some(pattern => pattern.test(label));
    });
  }
  async function createOrGetChatGPTShareUrl() {
    if (detectPagePlatform().id !== 'chatgpt' || !getChatRoute()) {
      throw new Error('Open a ChatGPT conversation first. This action currently creates share links for ChatGPT chats.');
    }
    const existing = readShareUrl();
    if (existing) return existing;
    const shareButton = [...document.querySelectorAll('button, [role="button"]')].find(button => {
      if (!visibleElement(button)) return false;
      const label = [button.innerText, button.getAttribute('aria-label'), button.title, button.dataset.testid]
        .filter(Boolean).join(' ').trim();
      return /(^|\b)share(\b|$)/i.test(label) && !/shared link/i.test(label);
    });
    if (!shareButton) throw new Error('Could not find ChatGPT’s Share button. Open the conversation fully and try again.');
    shareButton.click();
    await sleep(350);
    let link = await waitForShareUrl(900);
    if (link) return link;
    const createButton = findShareAction([/create\s+(a\s+)?link/i, /create\s+shared\s+link/i, /share\s+link/i]);
    if (createButton) {
      createButton.click();
      link = await waitForShareUrl(12000);
      if (link) return link;
    }
    const copyButton = findShareAction([/copy\s+link/i, /copy\s+shared\s+link/i]);
    if (copyButton) {
      copyButton.click();
      await sleep(350);
      link = readShareUrl();
      if (link) return link;
      try {
        const clipboard = await navigator.clipboard.readText();
        const url = new URL(clipboard.trim());
        if (url.protocol === 'https:' && /(^|\.)chatgpt\.com$/.test(url.hostname) &&
            /^\/share\/[A-Za-z0-9_-]+/.test(url.pathname)) return url.href;
      } catch {}
    }
    throw new Error('ChatGPT did not expose a share URL. Check the Share dialog and try again.');
  }

  async function archiveAndBeautify() {
    if (archiveButton.disabled) return;
    archiveButton.disabled = true;
    let destination = null;
    try {
      destination = window.open('about:blank', '_blank');
      if (!destination) throw new Error('The browser blocked the ChatVault tab. Allow popups for ChatGPT and try again.');
      status('Creating or retrieving the ChatGPT share link…');
      const shareUrl = await createOrGetChatGPTShareUrl();
      const target = new URL(shareUrl);
      if (target.origin !== 'https://chatgpt.com' && target.origin !== 'https://chat.openai.com') {
        throw new Error('ChatGPT returned an unexpected share-link host.');
      }
      const handoff = new URL(CHATVAULT_HOME);
      handoff.searchParams.set('cv-share', target.href);
      handoff.searchParams.set('cv-auto', '1');
      destination.location.replace(handoff.href);
      status('✓ Share link captured. ChatVault is importing, archiving and beautifying this conversation in the new tab.');
    } catch (error) {
      if (destination && !destination.closed) destination.close();
      status(error.message || 'Could not archive this conversation.', true);
    } finally {
      archiveButton.disabled = false;
    }
  }
  archiveButton.addEventListener('click', archiveAndBeautify);

  async function copyAgentHandoff() {
    if (handoffButton.disabled) return;
    handoffButton.disabled = true;
    try {
      status('Reading the conversation and preparing agent handoff…');
      const conv = await collectCurrentConversation();
      if (!conv || !Array.isArray(conv.messages) || !conv.messages.length) {
        throw new Error('No conversation messages were found on this page.');
      }
      const transcript = renderMarkdown(conv);
      const structuredBrief = buildAgentHandoff(conv);
      const handoff = [
        structuredBrief,
        '## Full conversation transcript',
        '',
        transcript.trim(),
        ''
      ].join('\n');
      try {
        await navigator.clipboard.writeText(handoff);
      } catch (clipboardError) {
        const textarea = document.createElement('textarea');
        textarea.value = handoff;
        textarea.setAttribute('readonly', '');
        textarea.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
        document.body.appendChild(textarea);
        textarea.select();
        const copied = document.execCommand('copy');
        textarea.remove();
        if (!copied) throw clipboardError;
      }
      status(`✓ Agent handoff copied to clipboard (${conv.messages.length} messages). Paste it straight into your coding agent.`);
    } catch (error) {
      console.error(PREFIX, error);
      status(error.message || 'Could not generate the agent handoff.', true);
    } finally {
      handoffButton.disabled = false;
    }
  }
  handoffButton.addEventListener('click', copyAgentHandoff);

  async function beautifyCurrent() {
    status('Beautifying conversation…');
    const conv = await collectCurrentConversation();
    const result = beautifyConversation(conv);
    const base = slugify(conv.title);
    const pdfConv = toConversation({
      title: conv.title + ' (beautified)', source: conv.source,
      messages: [{ role: 'assistant', content: result.variants.report }],
      platform: conv.metadata?.platform, method: 'beautify'
    });
    const files = [
      { name: base + '.original.md', data: result.original },
      { name: base + '.clean.md', data: result.variants.clean },
      { name: base + '.report.md', data: result.variants.report },
      { name: base + '.knowledge-base.md', data: result.variants.kb },
      { name: base + '.intelligence-report.md', data: result.intelligenceReport },
      { name: base + '.editorial-prompt.md', data: result.editorialPrompt },
      { name: base + '.beautified.pdf', data: await blobBytes(makePdf(pdfConv)) }
    ];
    downloadBlob(await makeZip(files), base + '-beautified.zip');
    status(`✓ Beautified archive saved — ${files.length} files, original preserved.`);
  }

  const fetchImages = urls => loadImages(urls, (i, total) => status(`Fetching image ${i} of ${total}…`));
  const missingNote = failed => failed.length ? ` ${failed.length} could not be downloaded.` : '';
  const imageName = (i, image) => `image-${String(i + 1).padStart(3, '0')}.${image.ext}`;

  async function exportImages() {
    status('Looking for images…');
    let urls = [], title;
    try {
      const conv = await collectCurrentConversation();
      urls = collectImageUrls(conv);
      title = conv.title;
    }
    catch (error) {
      if (detectPagePlatform().id === 'devin') throw error;
      console.warn(PREFIX, 'conversation read failed, scanning the page instead:', error);
    }
    const loaded = await fetchImages(urls);
    // ChatGPT's stored data can miss or hide pictures that are visible on the page.
    if (!urls.length || loaded.failed.length) {
      const extra = collectPageImages(document).map(imageSrc).filter(url => !urls.includes(url));
      for (const [url, image] of (await fetchImages(extra)).images) loaded.images.set(url, image);
    }
    const unique = [...new Map([...loaded.images.values()].map(image => [image.dataUrl, image])).values()];
    if (!unique.length) {
      throw new Error(loaded.failed.length
        ? `Found ${loaded.failed.length} image(s) but none could be downloaded. See the console for details.`
        : 'No images found. Scroll to the top of the chat so every message loads, then try again.');
    }
    title ||= document.title.replace(/\s*[-|]\s*(ChatGPT|Claude|Gemini|Grok|DeepSeek|Devin).*$/i, '');
    downloadBlob(makeZip(unique.map((image, i) => ({ name: imageName(i, image), data: image.bytes }))),
      slugify(title) + '-images.zip');
    status(`✓ ${unique.length} image(s) saved.${missingNote(loaded.failed)}`);
  }

  async function run(format) {
    Object.values(buttons).forEach(b => { b.disabled = true; });
    let printWindow = null;
    try {
      if (format === 'beautify') return await beautifyCurrent();
      if (format === 'images') return await exportImages();
      // Opened now, while the click still counts, so it is not blocked after images load.
      if (format === 'print') {
        printWindow = window.open('', '_blank');
        if (!printWindow) throw new Error('Popup blocked. Allow popups for this site and try again.');
      }
      status('Extracting conversation…');
      const conv = await collectCurrentConversation();
      const base = slugify(conv.title);

      if (format === 'md') {
        downloadBlob(new Blob(['\uFEFF', renderMarkdown(conv)], { type: 'text/markdown;charset=utf-8' }), base + '.md');
        return status(`✓ Markdown saved — ${conv.messages.length} messages.`);
      }

      const { images, failed } = await fetchImages(collectImageUrls(conv));
      const count = images.size ? `, ${images.size} image(s)` : '';
      if (format === 'html') {
        downloadBlob(new Blob([renderHtml(conv, { images })], { type: 'text/html;charset=utf-8' }), base + '.html');
        return status(`✓ HTML archive saved${count}.${missingNote(failed)}`);
      }
      if (format === 'print') {
        openPrintWindow(renderHtml(conv, { print: true, images }), printWindow);
        printWindow = null;
        return status(`✓ Print dialog opened. Choose “Save as PDF”.${missingNote(failed)}`);
      }

      status('Building PDF…');
      await addJpegData(images);
      const pdf = makePdf(conv, { images });
      if (format === 'pdf') {
        downloadBlob(pdf, base + '.pdf');
        return status(`✓ PDF saved — ${(pdf.size / 1024).toFixed(0)} KB${count}.${missingNote(failed)}`);
      }

      status('Building ZIP archive…');
      const imagePaths = new Map();
      const imageFiles = [...images].map(([url, image], i) => {
        const name = 'images/' + imageName(i, image);
        imagePaths.set(url, name);
        return { name, data: image.bytes };
      });
      const [pdfBytes, htmlBytes, jsonBytes] = await Promise.all([
        blobBytes(pdf),
        blobBytes(new Blob([renderHtml(conv, { images })], { type: 'text/html' })),
        blobBytes(new Blob([JSON.stringify(conv, null, 2)], { type: 'application/json' }))
      ]);
      downloadBlob(makeZip([
        { name: base + '.md', data: renderMarkdown(conv, { imagePaths }) },
        { name: base + '.pdf', data: pdfBytes },
        { name: base + '.html', data: htmlBytes },
        { name: base + '.json', data: jsonBytes },
        ...imageFiles
      ]), base + '.zip');
      status(`✓ ZIP saved — ${conv.messages.length} messages${count}.${missingNote(failed)}`);
    } catch (error) {
      if (printWindow) printWindow.close();
      console.error(PREFIX, error);
      status(error.message || 'Export failed. Check the console.', true);
    } finally {
      Object.values(buttons).forEach(b => { b.disabled = false; });
    }
  }

  for (const [key, button] of Object.entries(buttons)) button.addEventListener('click', () => run(key));
  console.log(PREFIX, 'v3 ready — BEAUTIFY / MD / PDF / PRINT / HTML / ZIP / IMAGES.');
})();
