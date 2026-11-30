// Non-ink page objects: typed text, pictures and study tape.
//   text:  { id, type: 'text', x, y, w, text, size, color }
//   image: { id, type: 'image', x, y, w, h, blob }
//   tape:  { id, type: 'tape', x, y, w, h, color, hidden }

import * as db from './db.js';
import { inkColor } from './theme.js';

export const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif';
export const LINE_HEIGHT = 1.32;

// ---------------------------------------------------------------------------
// Text layout (cached per item object; items are replaced, never mutated)

const measureCtx = document.createElement('canvas').getContext('2d');
const layoutCache = new WeakMap();

function wrapPara(para, w) {
  const out = [];
  let line = '';
  const width = (s) => measureCtx.measureText(s).width;
  for (const tok of para.match(/\s+|\S+/g) || []) {
    const test = line + tok;
    if (width(test) <= w) {
      line = test;
      continue;
    }
    if (/^\s/.test(tok)) {
      out.push(line);
      line = '';
      continue;
    }
    if (line) out.push(line.trimEnd());
    line = '';
    if (width(tok) <= w) {
      line = tok;
      continue;
    }
    let chunk = '';
    for (const ch of tok) {
      if (chunk && width(chunk + ch) > w) {
        out.push(chunk);
        chunk = ch;
      } else {
        chunk += ch;
      }
    }
    line = chunk;
  }
  out.push(line);
  return out;
}

function textLayout(it) {
  let L = layoutCache.get(it);
  if (L) return L;
  measureCtx.font = `${it.size}px ${FONT}`;
  const lines = [];
  for (const para of String(it.text || '').split('\n')) lines.push(...wrapPara(para, it.w));
  const lh = it.size * LINE_HEIGHT;
  L = { lines, lh, h: Math.max(1, lines.length) * lh };
  layoutCache.set(it, L);
  return L;
}

/** Unrotated box [x0, y0, x1, y1]. Items may also carry `rot` (radians, about their centre). */
export function itemRect(it) {
  if (it.type === 'text') return [it.x, it.y, it.x + it.w, it.y + textLayout(it).h];
  return [it.x, it.y, it.x + it.w, it.y + it.h];
}

export const itemCenter = (it) => {
  const r = itemRect(it);
  return [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2];
};

/** Bounding box on the page, taking rotation into account. */
export function itemBBox(it) {
  const r = itemRect(it);
  if (!it.rot) return r;
  const [cx, cy] = [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2];
  const c = Math.cos(it.rot), s = Math.sin(it.rot);
  const xs = [], ys = [];
  for (const [x, y] of [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]]) {
    xs.push(cx + (x - cx) * c - (y - cy) * s);
    ys.push(cy + (x - cx) * s + (y - cy) * c);
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Topmost item under (x, y) in page units, optionally of one type. */
export function itemAt(page, x, y, type, pad = 0) {
  const items = page.items || [];
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.trace) continue; // a tracing photo sits under the paper: never picked by a tap
    if (type && it.type !== type) continue;
    const b = itemRect(it);
    let px = x, py = y;
    if (it.rot) {
      // Test in the item's own (unrotated) frame.
      const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2, c = Math.cos(-it.rot), s = Math.sin(-it.rot);
      px = cx + (x - cx) * c - (y - cy) * s;
      py = cy + (x - cx) * s + (y - cy) * c;
    }
    if (px >= b[0] - pad && px <= b[2] + pad && py >= b[1] - pad && py <= b[3] + pad) return it;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Pictures

const imgCache = new Map();
const readyListeners = new Set();

export function onImageReady(fn) {
  readyListeners.add(fn);
}

function loadEntry(blobId) {
  let e = imgCache.get(blobId);
  if (!e) {
    e = { img: null, promise: null };
    e.promise = db.getBlob(blobId).then(async (b) => {
      if (!b) return null;
      const img = new Image();
      img.src = URL.createObjectURL(b);
      try {
        await img.decode();
      } catch {
        return null;
      }
      e.img = img;
      readyListeners.forEach((f) => f());
      return img;
    }).catch(() => null);
    imgCache.set(blobId, e);
    // Keep only recent pictures decoded (each photo can take ~10 MB).
    if (imgCache.size > 48) {
      const [oldId, old] = imgCache.entries().next().value;
      imgCache.delete(oldId);
      if (old.img) URL.revokeObjectURL(old.img.src);
    }
  } else {
    imgCache.delete(blobId);
    imgCache.set(blobId, e); // most recently used
  }
  return e;
}

const getImage = (blobId) => loadEntry(blobId).img;

/** Waits until all pictures in these items are loaded (for printing and snapshots). */
export function loadImages(items) {
  return Promise.all((items || []).filter((it) => it.type === 'image').map((it) => loadEntry(it.blob).promise));
}

/** Shrinks big photos so notes stay small and fast. Returns { blob, w, h }. */
export async function prepareImage(file, maxSide = 1600) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    let w = img.naturalWidth, h = img.naturalHeight;
    const k = Math.min(1, maxSide / Math.max(w, h));
    w = Math.round(w * k);
    h = Math.round(h * k);
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d');
    const png = file.type === 'image/png' || file.type === 'image/gif';
    if (!png) {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(img, 0, 0, w, h);
    const blob = await new Promise((r) => cv.toBlob(r, png ? 'image/png' : 'image/jpeg', 0.86));
    cv.width = cv.height = 0;
    return { blob, w, h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------------------------------------------------------------------------
// Drawing

function roundRectPath(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export const TRACE_FADE = 0.35; // default see-through amount for tracing photos

export const TAPE_COLORS = ['#f2b33d', '#6fb8ea', '#ee87a6', '#8ccf6b'];

function drawTape(ctx, it, z) {
  if (it.hidden) {
    roundRectPath(ctx, it.x, it.y, it.w, it.h, 3);
    ctx.fillStyle = it.color;
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.beginPath();
    for (let s = -it.h; s < it.w; s += 14) {
      ctx.moveTo(it.x + s, it.y + it.h);
      ctx.lineTo(it.x + s + it.h, it.y);
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.restore();
  } else {
    roundRectPath(ctx, it.x, it.y, it.w, it.h, 3);
    ctx.globalAlpha = 0.14;
    ctx.fillStyle = it.color;
    ctx.fill();
    ctx.globalAlpha = 0.85;
    ctx.setLineDash([5 / z, 4 / z]);
    ctx.lineWidth = 1.3 / z;
    ctx.strokeStyle = it.color;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }
}

export function drawItem(ctx, it, z, dark = false) {
  if (it.rot) {
    const [cx, cy] = itemCenter(it);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(it.rot);
    ctx.translate(-cx, -cy);
    drawItemFlat(ctx, it, z, dark);
    ctx.restore();
    return;
  }
  drawItemFlat(ctx, it, z, dark);
}

function drawItemFlat(ctx, it, z, dark) {
  if (it.type === 'image') {
    const img = getImage(it.blob);
    if (it.trace) {
      // Tracing photo: faded, like a picture seen through the paper.
      if (it.traceHidden || !img) return;
      const a = ctx.globalAlpha;
      ctx.globalAlpha = a * (it.fade ?? TRACE_FADE) * (dark ? 0.8 : 1);
      ctx.drawImage(img, it.x, it.y, it.w, it.h);
      ctx.globalAlpha = a;
    } else if (img) ctx.drawImage(img, it.x, it.y, it.w, it.h);
    else {
      ctx.fillStyle = dark ? '#2c2c31' : '#ecebe6';
      ctx.fillRect(it.x, it.y, it.w, it.h);
    }
  } else if (it.type === 'text') {
    const L = textLayout(it);
    ctx.font = `${it.size}px ${FONT}`;
    ctx.fillStyle = inkColor(it.color, dark);
    ctx.textBaseline = 'middle';
    L.lines.forEach((line, i) => ctx.fillText(line, it.x, it.y + i * L.lh + L.lh / 2));
  } else if (it.type === 'tape') {
    drawTape(ctx, it, z);
  }
}
