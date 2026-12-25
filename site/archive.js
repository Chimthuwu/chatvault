// Dependency-free ZIP and PDF writers for ChatVault.
// ZIP uses the STORE method (no compression library needed).
// PDF is a real, text-selectable A4 document using the standard Helvetica fonts.
// Non-WinAnsi characters are transliterated; use "Print-perfect PDF" for full Unicode.
// Images are embedded when the caller supplies their JPEG bytes (makePdf's `images` map).

import { messageToText, roleLabel, splitImages } from './core.js';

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
export function makeZip(files) {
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
export function makePdf(conv, { images } = {}) {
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

export async function blobBytes(blob) {
  return new Uint8Array(await blob.arrayBuffer());
}
