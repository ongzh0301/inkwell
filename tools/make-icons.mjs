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

// The icon is a sheet of paper filling the whole square (iOS rounds the corners)
// with a quick ink doodle on it: loopy pen line, a highlighter swipe and a star.
const PAPER_TOP = hex('#fffcf5');
const PAPER_BOT = hex('#f3ecdd');
const RULE = hex('#c9d8ee');
const MARGIN = hex('#f0a39b');
const HL = hex('#ffd447');
const INK = hex('#1f2c52');

/** A stroke: points [x, y, halfWidth] in unit coords. */
const strokes = [];

// Ruled lines and the red margin line.
const rules = [0.2, 0.32, 0.44, 0.56, 0.68, 0.8, 0.92].map((y) => ({ pts: [[-0.05, y, 0.0045], [1.05, y, 0.0045]], color: RULE, alpha: 1 }));
const margin = { pts: [[0.17, -0.05, 0.005], [0.17, 1.05, 0.005]], color: MARGIN, alpha: 1 };

// Highlighter swipe (flat, slightly tilted) under the doodle.
const hl = { pts: [], color: HL, alpha: 0.78, multiply: true };
for (let i = 0; i <= 40; i++) {
  const t = i / 40;
  hl.pts.push([0.25 + 0.6 * t, 0.7 - 0.04 * t + 0.006 * Math.sin(t * 9), 0.042]);
}

// Loopy cursive doodle: a prolate cycloid with three loops, tapered like a pen.
const ink = { pts: [], color: INK, alpha: 1 };
const loops = 3, N = 420;
for (let i = 0; i <= N; i++) {
  const t = i / N, a = t * loops * Math.PI * 2 - Math.PI * 0.5;
  // Loops on top, like joined-up cursive "e"s, rising slightly to the right.
  const x = 0.25 + 0.58 * t - 0.07 * Math.cos(a);
  const y = 0.6 + 0.11 * Math.sin(a) - 0.05 * t;
  const w = 0.008 + 0.013 * Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.04)), 0.5);
  ink.pts.push([x, y, w]);
}

// A small hand-drawn star, top right, drawn as one stroke.
const star = { pts: [], color: INK, alpha: 1 };
{
  const cx = 0.76, cy = 0.25, R = 0.1;
  const order = [0, 2, 4, 1, 3, 0];
  for (let k = 0; k < order.length - 1; k++) {
    const a0 = -Math.PI / 2 + (order[k] * 2 * Math.PI) / 5, a1 = -Math.PI / 2 + (order[k + 1] * 2 * Math.PI) / 5;
    for (let j = 0; j < 12; j++) {
      const u = j / 12;
      const wob = 0.004 * Math.sin((k * 12 + j) * 0.9);
      star.pts.push([cx + R * ((1 - u) * Math.cos(a0) + u * Math.cos(a1)) + wob, cy + R * ((1 - u) * Math.sin(a0) + u * Math.sin(a1)) - wob, 0.0115]);
    }
  }
}

strokes.push(...rules, margin, hl, ink, star);

/** Coverage mask (supersampled) of a stroke. */
function cover(st, S) {
  const m = new Uint8Array(S * S);
  const P = st.pts;
  for (let i = 0; i < P.length - 1; i++) {
    const [ax, ay, aw] = P[i], [bx, by, bw] = P[i + 1];
    const W = Math.max(aw, bw);
    const x0 = Math.max(0, Math.floor((Math.min(ax, bx) - W) * S)), x1 = Math.min(S - 1, Math.ceil((Math.max(ax, bx) + W) * S));
    const y0 = Math.max(0, Math.floor((Math.min(ay, by) - W) * S)), y1 = Math.min(S - 1, Math.ceil((Math.max(ay, by) + W) * S));
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1e-12;
    for (let py = y0; py <= y1; py++) {
      const y = (py + 0.5) / S;
      for (let px = x0; px <= x1; px++) {
        const o = py * S + px;
        if (m[o]) continue;
        const x = (px + 0.5) / S;
        let t = ((x - ax) * dx + (y - ay) * dy) / L2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = ax + dx * t - x, qy = ay + dy * t - y, w = aw + (bw - aw) * t;
        if (qx * qx + qy * qy <= w * w) m[o] = 1;
      }
    }
  }
  return m;
}

function render(size) {
  const SS = 4, S = size * SS;
  const img = new Float32Array(S * S * 3);
  for (let py = 0; py < S; py++) {
    const v = py / S;
    for (let px = 0; px < S; px++) {
      const o = (py * S + px) * 3;
      for (let c = 0; c < 3; c++) img[o + c] = PAPER_TOP[c] + (PAPER_BOT[c] - PAPER_TOP[c]) * v;
    }
  }
  for (const st of strokes) {
    const m = cover(st, S);
    for (let i = 0; i < m.length; i++) {
      if (!m[i]) continue;
      const o = i * 3;
      for (let c = 0; c < 3; c++) {
        const target = st.multiply ? (img[o + c] * st.color[c]) / 255 : st.color[c];
        img[o + c] += (target - img[o + c]) * st.alpha;
      }
    }
  }
  const out = Buffer.alloc(size * size * 4);
  const n = SS * SS;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const o = ((y * SS + sy) * S + x * SS + sx) * 3;
          r += img[o];
          g += img[o + 1];
          b += img[o + 2];
        }
      }
      const o = (y * size + x) * 4;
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
