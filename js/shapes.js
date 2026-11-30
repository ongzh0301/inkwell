// "Draw and hold" shape snapping.
// snapShape() recognises a rough line, circle, oval, rectangle, triangle or
// zig-zag. While the pen stays down, adjustShape() reshapes it to follow the
// pen; the shape is fixed when the pen lifts.

function rdp(P, tol, a = 0, b = P.length - 1, out = null) {
  if (!out) out = [P[a]];
  let maxD = -1, idx = -1;
  const A = P[a], B = P[b];
  const dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy) || 1e-9;
  for (let i = a + 1; i < b; i++) {
    const d = Math.abs((P[i].x - A.x) * dy - (P[i].y - A.y) * dx) / len;
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD > tol && idx > 0) {
    rdp(P, tol, a, idx, out);
    rdp(P, tol, idx, b, out);
  } else {
    out.push(B);
  }
  return out;
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

const DEG = Math.PI / 180;

/** Turns b around a to exactly 0°/45°/90°… if it's within `tol` of one. */
function snapAngle(a, b, tol = 4 * DEG) {
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
  if (len < 1) return b;
  const ang = Math.atan2(dy, dx), step = Math.PI / 4;
  const near = Math.round(ang / step) * step;
  if (Math.abs(ang - near) > tol) return b;
  return { x: a.x + Math.cos(near) * len, y: a.y + Math.sin(near) * len };
}

/**
 * Is this stroke a straight line? Fits a line through all the points (not just
 * first-to-last) and ignores the little hooks a Pencil makes when it lands and
 * when you stop to hold, so slightly wobbly real lines are still recognised.
 */
function fitLine(P, L) {
  // Leave out the first/last bit of the path (where hooks happen) for the fit.
  const trim = Math.min(14, 0.12 * L);
  const cum = [0];
  for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + dist(P[i], P[i - 1]));
  let T = P.filter((_, i) => cum[i] >= trim && cum[i] <= L - trim);
  if (T.length < 3) T = P;

  let mx = 0, my = 0;
  for (const p of T) {
    mx += p.x;
    my += p.y;
  }
  mx /= T.length;
  my /= T.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of T) {
    sxx += (p.x - mx) ** 2;
    syy += (p.y - my) ** 2;
    sxy += (p.x - mx) * (p.y - my);
  }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const ux = Math.cos(th), uy = Math.sin(th);

  // How far the middle part strays from the fitted line, and how long the line is.
  let maxDev = 0, rms = 0;
  for (const p of T) {
    const d = Math.abs((p.x - mx) * uy - (p.y - my) * ux);
    maxDev = Math.max(maxDev, d);
    rms += d * d;
  }
  rms = Math.sqrt(rms / T.length);
  let tMin = Infinity, tMax = -Infinity;
  for (const p of P) {
    const t = (p.x - mx) * ux + (p.y - my) * uy;
    tMin = Math.min(tMin, t);
    tMax = Math.max(tMax, t);
  }
  const extent = tMax - tMin;
  if (extent < 12) return null;
  const straight = maxDev < Math.max(4, 0.07 * extent) && rms < Math.max(2, 0.03 * extent);
  // Most of the path should run along the line (hooks and a wobble are fine; a U-turn isn't).
  if (!straight || extent < 0.72 * L) return null;

  // Ends: where the stroke started and finished, placed on the fitted line.
  const at = (p) => {
    const t = (p.x - mx) * ux + (p.y - my) * uy;
    return { x: mx + ux * t, y: my + uy * t };
  };
  const a = at(P[0]);
  const b = snapAngle(a, at(P[P.length - 1]));
  return { kind: 'line', a, b };
}

/**
 * Drops the cluster of points where the pen rested (at the start, and while
 * holding at the end), keeping one point at the resting spot.
 */
function trimDwell(P, R = 6) {
  if (P.length < 6) return P;
  const last = P[P.length - 1];
  let j = P.length - 1;
  while (j > 0 && dist(P[j - 1], last) < R) j--;
  const first = P[0];
  let i = 0;
  while (i < j && dist(P[i + 1], first) < R) i++;
  const out = [first, ...P.slice(i + 1, j), last];
  return out.length >= 4 ? out : P;
}

/** Returns a shape description, or null if the stroke doesn't look like a shape. */
export function snapShape(flat) {
  let P = [];
  for (let i = 0; i + 2 < flat.length; i += 3) {
    const q = { x: flat[i], y: flat[i + 1] };
    // Thin out the points so the tiny wobble of a resting pen doesn't add up to
    // a lot of extra path length (which made held lines look curvy).
    if (!P.length || dist(q, P[P.length - 1]) > 2) P.push(q);
  }
  P = trimDwell(P);
  if (P.length < 4) return null;
  let L = 0;
  for (let i = 1; i < P.length; i++) L += dist(P[i], P[i - 1]);
  if (L < 14) return null;

  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of P) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  const diag = Math.hypot(x1 - x0, y1 - y0);
  const first = P[0], last = P[P.length - 1];

  // Straight line
  const line = fitLine(P, L);
  if (line) return line;

  const closed = dist(first, last) < Math.max(0.2 * L, 14);
  if (closed) {
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
    if (rx > 3 && ry > 3) {
      let err = 0;
      for (const p of P) err += Math.abs(Math.hypot((p.x - cx) / rx, (p.y - cy) / ry) - 1);
      err /= P.length;
      if (err < 0.09) {
        if (Math.abs(rx - ry) / Math.max(rx, ry) < 0.12) return { kind: 'circle', cx, cy, r: (rx + ry) / 2 };
        return { kind: 'ellipse', cx, cy, rx, ry };
      }
    }
    let V = rdp(P, Math.max(4, 0.07 * diag));
    if (V.length > 2 && dist(V[0], V[V.length - 1]) < 0.25 * diag) V = V.slice(0, -1);
    // The start of a closed drawing is often mid-edge: drop vertices that barely turn.
    V = V.filter((v, i) => {
      const a = V[(i - 1 + V.length) % V.length], b = V[(i + 1) % V.length];
      const ang = Math.abs(Math.atan2(v.y - a.y, v.x - a.x) - Math.atan2(b.y - v.y, b.x - v.x));
      return Math.min(ang, Math.PI * 2 - ang) > 0.35;
    });
    if (V.length === 4) {
      const axis = V.every((v, i) => {
        const w = V[(i + 1) % 4];
        const a = Math.abs(Math.atan2(w.y - v.y, w.x - v.x)) % (Math.PI / 2);
        return Math.min(a, Math.PI / 2 - a) < 0.22;
      });
      if (axis) {
        return { kind: 'poly', closed: true, V: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] };
      }
    }
    if (V.length >= 3 && V.length <= 6) return { kind: 'poly', closed: true, V: V.map((v) => ({ ...v })) };
    return null;
  }

  // Open zig-zag / angle: straighten each segment.
  let V = rdp(P, Math.max(4, 0.06 * diag));
  // Little hooks where the pen landed or stopped are not real corners.
  const minSeg = Math.max(10, 0.15 * L);
  while (V.length > 2 && dist(V[0], V[1]) < minSeg) V.shift();
  while (V.length > 2 && dist(V[V.length - 1], V[V.length - 2]) < minSeg) V.pop();
  // Nor are gentle bends (a slightly curved line).
  V = V.filter((v, i) => {
    if (i === 0 || i === V.length - 1) return true;
    const a = V[i - 1], b = V[i + 1];
    let t = Math.abs(Math.atan2(b.y - v.y, b.x - v.x) - Math.atan2(v.y - a.y, v.x - a.x));
    t = Math.min(t, Math.PI * 2 - t);
    return t > 25 * DEG;
  });
  if (V.length === 2) return { kind: 'line', a: { ...V[0] }, b: snapAngle(V[0], V[1]) };
  if (V.length >= 3 && V.length <= 6) return { kind: 'poly', closed: false, V: V.map((v) => ({ ...v })) };
  // Anything else that mostly goes one way: you held the pen to get a line.
  if (dist(first, last) >= 0.6 * L) return { kind: 'line', a: { ...first }, b: snapAngle(first, last) };
  return null;
}

function bboxOf(s) {
  if (s.kind === 'circle') return [s.cx - s.r, s.cy - s.r, s.cx + s.r, s.cy + s.r];
  if (s.kind === 'ellipse') return [s.cx - s.rx, s.cy - s.ry, s.cx + s.rx, s.cy + s.ry];
  const V = s.kind === 'line' ? [s.a, s.b] : s.V;
  return [Math.min(...V.map((v) => v.x)), Math.min(...V.map((v) => v.y)), Math.max(...V.map((v) => v.x)), Math.max(...V.map((v) => v.y))];
}

const clampScale = (k) => (Math.abs(k) < 0.05 ? (k < 0 ? -0.05 : 0.05) : k);

/**
 * Reshapes `s` as the pen moves from `from` to `to` (page units).
 * Lines: the end under the pen follows it (length and angle).
 * Other shapes: they stretch from the side opposite the pen; circles stay round.
 */
export function adjustShape(s, from, to) {
  if (s.kind === 'line') {
    const moveB = dist(from, s.b) <= dist(from, s.a);
    const end = moveB ? s.b : s.a;
    const fixed = moveB ? s.a : s.b;
    // Follows the pen, and settles on exactly horizontal/vertical/45° when close.
    const moved = snapAngle(fixed, { x: end.x + to.x - from.x, y: end.y + to.y - from.y });
    return moveB ? { ...s, b: moved } : { ...s, a: moved };
  }
  const [bx0, by0, bx1, by1] = bboxOf(s);
  const cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2;
  const ax = Math.min(bx1, Math.max(bx0, 2 * cx - from.x));
  const ay = Math.min(by1, Math.max(by0, 2 * cy - from.y));

  if (s.kind === 'circle') {
    const d0 = Math.hypot(from.x - ax, from.y - ay);
    if (d0 < 1) return s;
    const k = Math.max(0.05, Math.hypot(to.x - ax, to.y - ay) / d0);
    return { kind: 'circle', cx: ax + (s.cx - ax) * k, cy: ay + (s.cy - ay) * k, r: s.r * k };
  }
  const w = bx1 - bx0, h = by1 - by0;
  const fx = from.x - ax, fy = from.y - ay;
  const sx = Math.abs(fx) > 0.15 * w && Math.abs(fx) > 2 ? clampScale((to.x - ax) / fx) : 1;
  const sy = Math.abs(fy) > 0.15 * h && Math.abs(fy) > 2 ? clampScale((to.y - ay) / fy) : 1;
  if (s.kind === 'ellipse') {
    return { kind: 'ellipse', cx: ax + (s.cx - ax) * sx, cy: ay + (s.cy - ay) * sy, rx: Math.abs(s.rx * sx), ry: Math.abs(s.ry * sy) };
  }
  return { ...s, V: s.V.map((v) => ({ x: ax + (v.x - ax) * sx, y: ay + (v.y - ay) * sy })) };
}

// ---------------------------------------------------------------------------
// Shape -> stroke points

function densify(poly, closed, step = 1.5) {
  const pts = closed ? [...poly, poly[0]] : poly;
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const n = Math.max(1, Math.ceil(dist(a, b) / step));
    for (let k = 0; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function ellipsePts(cx, cy, rx, ry, step = 1.5) {
  rx = Math.max(rx, 0.5);
  ry = Math.max(ry, 0.5);
  const per = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
  const n = Math.max(24, Math.ceil(per / step));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
    out.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
  }
  return out;
}

/** Flat stroke points [x, y, pressure, ...] for a shape. */
export function shapeToFlat(s) {
  let pts;
  if (s.kind === 'line') pts = densify([s.a, s.b], false);
  else if (s.kind === 'circle') pts = ellipsePts(s.cx, s.cy, s.r, s.r);
  else if (s.kind === 'ellipse') pts = ellipsePts(s.cx, s.cy, s.rx, s.ry);
  else pts = densify(s.V, s.closed);
  const f = [];
  for (const p of pts) f.push(Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100, 0.5);
  return f;
}
