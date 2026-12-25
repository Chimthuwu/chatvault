// Browser-side image loading: turns the image URLs in a conversation into real bytes.
// Used by the userscript, which can reach cross-origin hosts through GM_xmlhttpRequest.
import { getChatRoute, getSessionToken, imageSrc } from './extract-browser.js';

export function sniffImage(bytes) {
  const ascii = (from, to) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes[0] === 0x89 && ascii(1, 4) === 'PNG') return { mime: 'image/png', ext: 'png' };
  if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return { mime: 'image/jpeg', ext: 'jpg' };
  if (ascii(0, 4) === 'GIF8') return { mime: 'image/gif', ext: 'gif' };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  if (ascii(4, 8) === 'ftyp' && /^avi[fs]$/.test(ascii(8, 12))) return { mime: 'image/avif', ext: 'avif' };
  if (/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(ascii(0, 200))) return { mime: 'image/svg+xml', ext: 'svg' };
  return null;
}

export function bytesToDataUrl(bytes, mime) {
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

export async function loadImage(url) {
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

export async function loadImages(urls, onProgress = () => {}) {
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
export async function addJpegData(images, maxSide = 1600) {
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
