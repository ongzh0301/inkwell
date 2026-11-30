// Ink geometry.
//
// A stroke is stored as the raw pen samples it was drawn with:
//   { id, tool: 'pen' | 'hl', color, size, np?, pts: [x, y, pressure, x, y, pressure, ...] }
// in page units. Every time a stroke is drawn, its smooth shape is derived
// from those samples with the same maths, so the live preview and the saved
// stroke always match.
//
// Pipeline: raw samples -> exponential smoothing (position + pressure)
//           -> Catmull-Rom resampling -> filled outline.

export const HL_ALPHA = 0.38;

const STREAMLINE = 0.4;        // position smoothing: 0 = raw pen, closer to 1 = smoother but laggier
const PRESSURE_SMOOTH = 0.28;  // how quickly the width follows pressure changes
const MIN_GAP = 0.18;          // minimum distance between smoothed points (page units)
const RAW_MIN_GAP = 0.08;      // raw samples closer than this are not stored

export const DEFAULT_SMOOTH = STREAMLINE;

// ---- Pencil grain
// A pencil stroke is filled with a speckled pattern: each grain is either fully
// coloured or empty, so drawing a stroke piece by piece (live) looks the same as
// filling it at once. Grains are one screen pixel, whatever the zoom.

let grainMask = null;
const grainTiles = new Map();
const pencilPatterns = new WeakMap(); // canvas context -> Map(colour -> pattern)

function grainTile(color) {
  let cv = grainTiles.get(color);
  if (cv) return cv;
  if (!grainMask) {
    let seed = 1234567;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    grainMask = [];
    for (let i = 0; i < 64 * 64; i++) grainMask.push(rnd() < 0.72);
  }
  cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const g = cv.getContext('2d');
  g.fillStyle = color;
  for (let i = 0; i < grainMask.length; i++) if (grainMask[i]) g.fillRect(i % 64, Math.floor(i / 64), 1, 1);
  if (grainTiles.size > 24) grainTiles.clear();
  grainTiles.set(color, cv);
  return cv;
}

/** The fill for a stroke: its colour, or the grainy pencil pattern in that colour. */
export function inkFill(ctx, s, color) {
  if (s.style !== 'pencil' || s.tool !== 'pen') return color;
  let m = pencilPatterns.get(ctx);
  if (!m) pencilPatterns.set(ctx, (m = new Map()));
  let p = m.get(color);
  if (!p) {
    p = ctx.createPattern(grainTile(color), 'repeat');
    if (!p) return color;
    m.set(color, p);
  }
  const t = ctx.getTransform(), k = Math.hypot(t.a, t.b) || 1;
  try {
    p.setTransform(new DOMMatrix([1 / k, 0, 0, 1 / k, 0, 0])); // grain in device pixels, anchored to the page
  } catch {
    /* older Safari: grain scales with zoom */
  }
  return p;
}

/**
 * Returns a function mapping pressure (0..1) to radius for this stroke.
 * Pen styles: 'fine' (even width), 'pen' (gentle pressure), 'brush' (strong pressure, thin tips),
 * 'pencil' (light pressure response, drawn with a grain texture: see inkFill).
 */
function radiusFn(stroke) {
  const base = stroke.size / 2;
  if (stroke.tool === 'hl' || stroke.np || stroke.style === 'fine') return () => base;
  const c = (p) => (p < 0 ? 0 : p > 1 ? 1 : p);
  if (stroke.style === 'brush') return (p) => base * (0.12 + 1.6 * Math.pow(c(p), 1.15));
  if (stroke.style === 'pencil') return (p) => base * (0.45 + 0.75 * c(p));
  // sqrt boosts light pressure so normal handwriting is not too thin.
  return (p) => base * (0.4 + 0.85 * Math.sqrt(c(p)));
}

class Smoother {
  constructor(rf, streamline = STREAMLINE) {
    this.k = 1 - streamline;
    this.rf = rf;
    this.pts = [];
    this.e = null;
    this.rawX = 0;
    this.rawY = 0;
  }

  push(x, y, p) {
    let e = this.e;
    if (!e) {
      e = this.e = { x, y, p };
    } else {
      const k = this.k;
      e.x += (x - e.x) * k;
      e.y += (y - e.y) * k;
      e.p += (p - e.p) * PRESSURE_SMOOTH;
    }
    this.rawX = x;
    this.rawY = y;
    const last = this.pts[this.pts.length - 1];
    if (!last || Math.hypot(e.x - last.x, e.y - last.y) >= MIN_GAP) {
      this.pts.push({ x: e.x, y: e.y, r: this.rf(e.p) });
    }
  }

  /** Ends the stroke exactly where the pen lifted. */
  finish() {
    if (!this.e) return;
    const last = this.pts[this.pts.length - 1];
    if (Math.hypot(this.rawX - last.x, this.rawY - last.y) >= MIN_GAP) {
      this.pts.push({ x: this.rawX, y: this.rawY, r: this.rf(this.e.p) });
    }
  }
}

function stepFor(r) {
  const s = r * 0.55;
  return s < 0.2 ? 0.2 : s > 2 ? 2 : s;
}

/** Appends points along the Catmull-Rom curve from p1 to p2. */
function resampleSegment(p0, p1, p2, p3, out, includeStart) {
  const d = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const n = Math.max(1, Math.ceil(d / stepFor(Math.min(p1.r, p2.r))));
  for (let i = includeStart ? 0 : 1; i <= n; i++) {
    const t = i / n, t2 = t * t, t3 = t2 * t;
    const x = 0.5 * (2 * p1.x + (-p0.x + p2.x) * t +
      (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
      (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
    const y = 0.5 * (2 * p1.y + (-p0.y + p2.y) * t +
      (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
      (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
    out.push({ x, y, r: p1.r + (p2.r - p1.r) * t });
  }
}

function resampleAll(S) {
  const out = [];
  if (S.length === 1) {
    out.push({ x: S[0].x, y: S[0].y, r: S[0].r });
    return out;
  }
  for (let j = 0; j < S.length - 1; j++) {
    resampleSegment(S[j - 1] || S[j], S[j], S[j + 1], S[j + 2] || S[j + 1], out, j === 0);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Outline for saved strokes: a filled ribbon (left edge forward, right edge
// back) split at tight corners, with round caps. All sub-shapes are wound the
// same way, so the non-zero fill rule unions them with no gaps or holes.

function addCircle(path, x, y, r) {
  path.moveTo(x + r, y);
  path.arc(x, y, r, 0, Math.PI * 2);
  path.closePath();
}

function addRibbon(path, R, a, b) {
  const n = b - a + 1;
  const nx = new Float64Array(n), ny = new Float64Array(n);
  let found = -1;
  for (let i = a; i <= b; i++) {
    const q0 = R[i > a ? i - 1 : a], q1 = R[i < b ? i + 1 : b];
    const dx = q1.x - q0.x, dy = q1.y - q0.y, len = Math.hypot(dx, dy);
    if (len > 1e-9) {
      nx[i - a] = dy / len;
      ny[i - a] = -dx / len;
      if (found < 0) found = i - a;
    } else {
      nx[i - a] = NaN;
    }
  }
  if (found < 0) return;
  // Fill in degenerate normals from neighbours.
  for (let k = 0; k < n; k++) {
    if (Number.isNaN(nx[k])) {
      const src = k === 0 ? found : k - 1;
      nx[k] = nx[src];
      ny[k] = ny[src];
    }
  }
  let p = R[a];
  path.moveTo(p.x + nx[0] * p.r, p.y + ny[0] * p.r);
  for (let k = 1; k < n; k++) {
    p = R[a + k];
    path.lineTo(p.x + nx[k] * p.r, p.y + ny[k] * p.r);
  }
  for (let k = n - 1; k >= 0; k--) {
    p = R[a + k];
    path.lineTo(p.x - nx[k] * p.r, p.y - ny[k] * p.r);
  }
  path.closePath();
}

function buildOutline(R) {
  const path = new Path2D();
  const n = R.length;
  if (!n) return path;
  addCircle(path, R[0].x, R[0].y, R[0].r);
  if (n === 1) return path;
  let start = 0;
  for (let i = 1; i < n - 1; i++) {
    const ax = R[i].x - R[i - 1].x, ay = R[i].y - R[i - 1].y;
    const bx = R[i + 1].x - R[i].x, by = R[i + 1].y - R[i].y;
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    if (la < 1e-9 || lb < 1e-9) continue;
    let c = (ax * bx + ay * by) / (la * lb);
    c = c > 1 ? 1 : c < -1 ? -1 : c;
    const ang = Math.acos(c);
    // Split where the inner edge would fold over itself.
    if (ang > 1.1 || (ang > 1e-4 && ((la + lb) * 0.5) / ang < R[i].r * 1.05)) {
      addRibbon(path, R, start, i);
      addCircle(path, R[i].x, R[i].y, R[i].r);
      start = i;
    }
  }
  addRibbon(path, R, start, n - 1);
  addCircle(path, R[n - 1].x, R[n - 1].y, R[n - 1].r);
  return path;
}

const geomCache = new WeakMap();

/** Cached render data for a stroke: { path, bbox: [x0,y0,x1,y1], samples: Float32Array [x,y,r,...] } */
export function getGeom(stroke) {
  let g = geomCache.get(stroke);
  if (g) return g;
  const sm = new Smoother(radiusFn(stroke), stroke.sm ?? STREAMLINE);
  const p = stroke.pts;
  for (let i = 0; i + 2 < p.length; i += 3) sm.push(p[i], p[i + 1], p[i + 2]);
  sm.finish();
  const R = resampleAll(sm.pts);
  const samples = new Float32Array(R.length * 3);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  R.forEach((q, i) => {
    samples[i * 3] = q.x;
    samples[i * 3 + 1] = q.y;
    samples[i * 3 + 2] = q.r;
    if (q.x - q.r < x0) x0 = q.x - q.r;
    if (q.y - q.r < y0) y0 = q.y - q.r;
    if (q.x + q.r > x1) x1 = q.x + q.r;
    if (q.y + q.r > y1) y1 = q.y + q.r;
  });
  g = { path: buildOutline(R), bbox: [x0, y0, x1, y1], samples };
  geomCache.set(stroke, g);
  return g;
}

export function invalidateGeom(stroke) {
  geomCache.delete(stroke);
}

// ---------------------------------------------------------------------------
// Live drawing while the pen is down.
//
// Finished curve segments are appended to the "ink" canvas once and never
// redrawn. Only the short unfinished tail (plus the pen tip and predicted
// points) is redrawn each frame on the overlay canvas, so the cost per frame
// stays constant however long the stroke gets.

function addTrap(ctx, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
  if (d < 1e-6 || d <= Math.abs(a.r - b.r)) return;
  const th = Math.atan2(dy, dx), al = Math.acos((a.r - b.r) / d);
  const c1 = Math.cos(th + al), s1 = Math.sin(th + al);
  const c2 = Math.cos(th - al), s2 = Math.sin(th - al);
  ctx.moveTo(a.x + a.r * c2, a.y + a.r * s2);
  ctx.lineTo(b.x + b.r * c2, b.y + b.r * s2);
  ctx.lineTo(b.x + b.r * c1, b.y + b.r * s1);
  ctx.lineTo(a.x + a.r * c1, a.y + a.r * s1);
  ctx.closePath();
}

function fillSamples(ctx, out, prev) {
  if (!out.length) return prev;
  ctx.beginPath();
  for (const s of out) {
    if (prev) addTrap(ctx, prev, s);
    addCircle(ctx, s.x, s.y, s.r);
    prev = s;
  }
  ctx.fill();
  return prev;
}

export class LiveStroke {
  constructor(stroke) {
    this.stroke = stroke;
    this.sm = new Smoother(radiusFn(stroke), stroke.sm ?? STREAMLINE);
    this.drawn = 0;     // number of finished segments already on the ink canvas
    this.prev = null;   // last sample drawn on the ink canvas
    this.tipX = 0;
    this.tipY = 0;
  }

  add(x, y, p) {
    this.tipX = x;
    this.tipY = y;
    const pts = this.stroke.pts, n = pts.length;
    if (n && Math.hypot(x - pts[n - 3], y - pts[n - 2]) < RAW_MIN_GAP) return;
    const rx = Math.round(x * 100) / 100;
    const ry = Math.round(y * 100) / 100;
    const rp = Math.round(p * 1000) / 1000;
    pts.push(rx, ry, rp);
    this.sm.push(rx, ry, rp);
  }

  /** Draws newly finished segments onto the persistent ink canvas. */
  drawStable(ctx) {
    const S = this.sm.pts;
    if (this.drawn > S.length - 3) return;
    const out = [];
    while (this.drawn <= S.length - 3) {
      const j = this.drawn;
      resampleSegment(S[j - 1] || S[j], S[j], S[j + 1], S[j + 2], out, j === 0);
      this.drawn++;
    }
    this.prev = fillSamples(ctx, out, this.prev);
  }

  /** Draws the unfinished tail, pen tip and predicted points (redrawn each frame). */
  drawTail(ctx, predicted) {
    const S = this.sm.pts;
    if (!S.length) return;
    const out = [];
    if (S.length === 1) out.push(S[0]);
    else {
      for (let j = this.drawn; j <= S.length - 2; j++) {
        resampleSegment(S[j - 1] || S[j], S[j], S[j + 1], S[j + 2] || S[j + 1], out, j === 0);
      }
    }
    const last = S[S.length - 1];
    let tx = last.x, ty = last.y;
    const extra = [{ x: this.tipX, y: this.tipY }];
    if (predicted) extra.push(...predicted);
    for (const q of extra) {
      if (Math.hypot(q.x - tx, q.y - ty) > 0.05) {
        out.push({ x: q.x, y: q.y, r: last.r });
        tx = q.x;
        ty = q.y;
      }
    }
    fillSamples(ctx, out, this.prev);
    // Area touched (page units), so only that part of the overlay is cleared next frame.
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const pts = this.prev ? [this.prev, ...out] : out;
    for (const s of pts) {
      if (s.x - s.r < x0) x0 = s.x - s.r;
      if (s.y - s.r < y0) y0 = s.y - s.r;
      if (s.x + s.r > x1) x1 = s.x + s.r;
      if (s.y + s.r > y1) y1 = s.y + s.r;
    }
    return pts.length ? [x0, y0, x1, y1] : null;
  }
}
