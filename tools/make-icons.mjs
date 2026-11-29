// Generates the app icons (PNG) with no dependencies.
// Run from the project folder:  node tools/make-icons.mjs

import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const BG_TOP = hex('#2d4378');
const BG_BOT = hex('#1c2747');
const PAPER = hex('#fbf8f1');
const RULE = hex('#cdd8ea');
const INK = hex('#1f2c52');

// Handwriting-like wave as a polyline with varying thickness (unit coords).
const stroke = [];
for (let i = 0; i <= 160; i++) {
  const t = i / 160;
  const x = 0.31 + 0.38 * t;
  const y = 0.53 - 0.085 * Math.sin(t * Math.PI * 2.5) + 0.02 * t;
  const w = 0.012 + 0.02 * Math.pow(Math.sin(Math.PI * t), 0.6);
  stroke.push([x, y, w]);
}

function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function inStroke(x, y) {
  if (x < 0.27 || x > 0.73 || y < 0.38 || y > 0.68) return false;
  for (let i = 0; i < stroke.length - 1; i++) {
    const [ax, ay, aw] = stroke[i], [bx, by, bw] = stroke[i + 1];
    const dx = bx - ax, dy = by - ay;
    let t = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy);
    t = Math.max(0, Math.min(1, t));
    const px = ax + dx * t, py = ay + dy * t, w = aw + (bw - aw) * t;
    if ((x - px) ** 2 + (y - py) ** 2 <= w * w) return true;
  }
  return false;
}

function colorAt(x, y) {
  if (inRoundRect(x, y, 0.22, 0.17, 0.78, 0.83, 0.045)) {
    if (inStroke(x, y)) return INK;
    for (const ly of [0.33, 0.43, 0.63, 0.73]) if (Math.abs(y - ly) < 0.004 && x > 0.27 && x < 0.73) return RULE;
    return PAPER;
  }
  return BG_TOP.map((c, i) => c + (BG_BOT[i] - c) * y);
}

function render(size) {
  const SS = 4;
  const out = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = colorAt((px + (sx + 0.5) / SS) / size, (py + (sy + 0.5) / SS) / size);
          r += c[0];
          g += c[1];
          b += c[2];
        }
      }
      const o = (py * size + px) * 4, n = SS * SS;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
      out[o + 3] = 255;
    }
  }
  return png(size, out);
}

mkdirSync('icons', { recursive: true });
for (const [name, size] of [['apple-touch-icon.png', 180], ['icon-192.png', 192], ['icon-512.png', 512]]) {
  writeFileSync(`icons/${name}`, render(size));
  console.log(`icons/${name}`);
}
