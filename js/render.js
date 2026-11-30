import { PAGE_W, PAGE_H, drawPaper } from './paper.js';
import { getGeom, inkFill, HL_ALPHA } from './ink.js';
import { drawItem, itemBBox, loadImages } from './items.js';
import { isDark, inkColor } from './theme.js';

/**
 * Draws paper and everything on a page. `ctx` must already be in page units.
 * view: [x0, y0, x1, y1] visible area in page units for culling, or null.
 * opts:
 *   sel     { ids: Set, tf: { ox, oy, dx, dy, s } } draws the selection moved/scaled
 *   fade    { rec, t } strokes recorded later than t (ms) in recording `rec` are faded (audio replay)
 *   hideId  item id not to draw (text being edited)
 *   noTape  skip study tape (printing)
 *   noTrace skip tracing photos (printing, flashcards)
 *   dark    force light (false) or dark (true); default follows the app appearance
 */
export function drawPage(ctx, page, nb, z, view, opts = {}) {
  const dark = opts.dark ?? isDark();
  drawPaper(ctx, nb.paper, z, nb.paperColor, dark);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, PAGE_W, PAGE_H);
  ctx.clip();
  drawObjects(ctx, page.strokes, page.items || [], z, view, { ...opts, dark });
  ctx.restore();
}

function withObj(ctx, obj, bbox, view, opts, draw) {
  if (opts.hideId === obj.id) return;
  const sel = opts.sel;
  if (sel && sel.ids.has(obj.id)) {
    if (sel.ghost) return; // being dragged: drawn on the overlay instead
    const t = sel.tf;
    if (t.dx || t.dy || t.s !== 1 || t.rot) {
      ctx.save();
      if (t.rot) {
        ctx.translate(t.cx, t.cy);
        ctx.rotate(t.rot);
        ctx.translate(-t.cx, -t.cy);
      }
      ctx.translate(t.ox + t.dx, t.oy + t.dy);
      ctx.scale(t.s, t.s);
      ctx.translate(-t.ox, -t.oy);
      draw();
      ctx.restore();
      return;
    }
  }
  if (view && (bbox[2] < view[0] || bbox[0] > view[2] || bbox[3] < view[1] || bbox[1] > view[3])) return;
  draw();
}

/** Draws strokes and items in their layer order: pictures, highlighter, ink, text, tape. */
export function drawObjects(ctx, strokes, items, z, view, opts = {}) {
  const dark = opts.dark ?? isDark();
  // Tracing photos first (under everything), then pictures.
  if (!opts.noTrace) for (const it of items) if (it.trace) withObj(ctx, it, itemBBox(it), view, opts, () => drawItem(ctx, it, z, dark));
  for (const it of items) if (it.type === 'image' && !it.trace) withObj(ctx, it, itemBBox(it), view, opts, () => drawItem(ctx, it, z, dark));

  const fade = opts.fade;
  const alphaOf = (s, base) => base * (s.alpha ?? 1) * (fade && s.rec === fade.rec && s.t > fade.t ? 0.16 : 1);

  // Highlighter multiplies on light paper; on dark paper it is simply see-through.
  // Same-colour highlighter is filled as one shape, so where pieces overlap
  // (after the precise eraser splits a stroke, or a stroke crosses itself) it
  // doesn't turn darker.
  if (!dark) ctx.globalCompositeOperation = 'multiply';
  const groups = new Map();
  for (const s of strokes) {
    if (s.tool !== 'hl') continue;
    const g = getGeom(s);
    const own = opts.sel && opts.sel.ids.has(s.id);
    if (own || opts.hideId === s.id) {
      // Selected (maybe being moved): drawn on its own.
      withObj(ctx, s, g.bbox, view, opts, () => {
        ctx.globalAlpha = alphaOf(s, HL_ALPHA);
        ctx.fillStyle = inkColor(s.color, dark);
        ctx.fill(g.path);
      });
      continue;
    }
    const b = g.bbox;
    if (view && (b[2] < view[0] || b[0] > view[2] || b[3] < view[1] || b[1] > view[3])) continue;
    const color = inkColor(s.color, dark), a = alphaOf(s, HL_ALPHA), key = color + '|' + a;
    let grp = groups.get(key);
    if (!grp) groups.set(key, (grp = { color, a, path: new Path2D() }));
    grp.path.addPath(g.path);
  }
  for (const grp of groups.values()) {
    ctx.globalAlpha = grp.a;
    ctx.fillStyle = grp.color;
    ctx.fill(grp.path);
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  for (const s of strokes) {
    if (s.tool === 'hl') continue;
    const g = getGeom(s);
    withObj(ctx, s, g.bbox, view, opts, () => {
      ctx.globalAlpha = alphaOf(s, 1);
      ctx.fillStyle = inkFill(ctx, s, inkColor(s.color, dark));
      ctx.fill(g.path);
    });
  }
  ctx.globalAlpha = 1;

  for (const it of items) if (it.type === 'text') withObj(ctx, it, itemBBox(it), view, opts, () => drawItem(ctx, it, z, dark));
  if (!opts.noTape) {
    for (const it of items) if (it.type === 'tape') withObj(ctx, it, itemBBox(it), view, opts, () => drawItem(ctx, it, z, dark));
  }
}

/** Draws one pen stroke clipped to the page (used right after a stroke ends). */
export function drawInkStroke(ctx, s) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, PAGE_W, PAGE_H);
  ctx.clip();
  ctx.fillStyle = inkFill(ctx, s, inkColor(s.color));
  ctx.globalAlpha = s.alpha ?? 1;
  ctx.fill(getGeom(s).path);
  ctx.restore();
}

/** Renders some strokes/items cut out of a page onto white (for flashcards). Returns a PNG blob. */
export async function snapshot(strokes, items, bbox) {
  await loadImages(items);
  const pad = 14;
  const w = bbox[2] - bbox[0] + pad * 2, h = bbox[3] - bbox[1] + pad * 2;
  const scale = Math.min(2.5, 1400 / Math.max(w, h));
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(w * scale));
  cv.height = Math.max(1, Math.round(h * scale));
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.setTransform(scale, 0, 0, scale, (pad - bbox[0]) * scale, (pad - bbox[1]) * scale);
  drawObjects(ctx, strokes, items.filter((it) => it.type !== 'tape'), scale, null, { dark: false, noTrace: true });
  const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
  cv.width = cv.height = 0;
  return blob;
}
