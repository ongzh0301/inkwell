import { PAGE_W, PAGE_H, drawPaper } from './paper.js';
import { getGeom, HL_ALPHA } from './ink.js';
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
  for (let pass = 0; pass < 2; pass++) {
    const hl = pass === 0;
    // Highlighter multiplies on light paper; on dark paper it is simply see-through.
    if (hl && !dark) ctx.globalCompositeOperation = 'multiply';
    for (const s of strokes) {
      if ((s.tool === 'hl') !== hl) continue;
      const g = getGeom(s);
      withObj(ctx, s, g.bbox, view, opts, () => {
        let a = (hl ? HL_ALPHA : 1) * (s.alpha ?? 1);
        if (fade && s.rec === fade.rec && s.t > fade.t) a *= 0.16;
        ctx.globalAlpha = a;
        ctx.fillStyle = inkColor(s.color, dark);
        ctx.fill(g.path);
      });
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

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
  ctx.fillStyle = inkColor(s.color);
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
