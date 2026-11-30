// The note editor: canvases, Pencil/finger input, tools, selection, text,
// toolbar and menus.
//
// Canvas layers (all full-size, stacked):
//   cv-main     paper + everything on the pages, redrawn when the view changes
//   cv-ink      the stroke being drawn: finished segments are appended, never redrawn
//   cv-overlay  redrawn each frame: stroke tail, lasso, selection box, eraser ring, tape preview
// The live highlighter is drawn opaque and its layer gets CSS opacity, so it
// never darkens where it overlaps itself.

import { PAGE_W, PAGE_H, paperPicker } from './paper.js';
import { LiveStroke, getGeom, invalidateGeom, inkFill, DEFAULT_SMOOTH } from './ink.js';
import { openPopover, closePopover, isOpenFor, closedByThis } from './popover.js';
import { drawPage, drawInkStroke, drawObjects } from './render.js';
import { itemBBox, itemRect, itemCenter, itemAt, FONT, LINE_HEIGHT, TAPE_COLORS, TRACE_FADE, prepareImage, onImageReady } from './items.js';
import { snapShape, adjustShape, shapeToFlat } from './shapes.js';
import { isDark, inkColor, setTheme, createThemeSwitch } from './theme.js';
import * as db from './db.js';
import { settings, saveSettings } from './settings.js';
import { uid, clamp, $ } from './util.js';
import { openDialog, closeDialog, promptDialog } from './dialog.js';
import { exportNotebooks, printNotebook } from './export.js';
import {
  st, api, MARGIN, pageTop, pageById, pageIndexById, zMin, zMax, local, toWorld, toScreen, pageIndexAt,
  currentPageIndex, setPageTransform, clampCam, markNbDirty, markDirty, flush, beginTx, touch, commitTx,
  undo, redo, newPage, syncPageIds,
} from './core.js';
import { initPagesPanel, togglePagesPanel } from './pages-panel.js';
import { canFullScreen, setFullScreen } from './fullscreen.js';
import { initDiagnostics, logEvent, readLog, readCloses, clearLog, noteFrame } from './diag.js';
import { initRecorder, stopRecording, unloadPlayer } from './recorder.js';
import { initStudy } from './study.js';
import { initPen, renderFavs, placeDock, swapToPrevious, openWheel, closeWheel, isWheelOpen, wheelMove, wheelUp, isScribble } from './pen.js';

const bgColor = () => (isDark() ? '#131316' : '#e9e8e4');
const PEN_COLORS = ['#1d1d22', '#2457d6', '#d63a3a', '#1f9254', '#7b3fd1'];
const HL_COLORS = ['#ffe14a', '#8ef09f', '#ff9fd8', '#8fd5ff', '#ffbf6b'];
// Colour picker: neutrals, then rows of deep / bright / light hues.
const COLOR_GRID = [
  '#1d1d22', '#3c3c43', '#64646c', '#8e8e96', '#b7b7bd', '#d9d9de', '#ffffff', '#7a5230',
  '#8e1b1b', '#b54a0a', '#8a6b00', '#1d5e2c', '#0b5c63', '#123f9c', '#3b2393', '#7d1d5f',
  '#d63a3a', '#e07b00', '#d6a800', '#1f9254', '#0e9aa7', '#2457d6', '#7b3fd1', '#d6478c',
  '#f08080', '#f5b061', '#f2d660', '#7ccf95', '#6fd0da', '#7fa4f0', '#b394ec', '#f09ac4',
];
const HL_GRID = [
  '#ffe14a', '#ffd166', '#ffbf6b', '#ff9f80', '#ff9fd8', '#e3a6ff', '#c9a6ff', '#a9b8ff',
  '#8fd5ff', '#8ef0e0', '#8ef09f', '#c8f07a', '#e6f06a', '#d9d9de', '#b7c4d6', '#f0c8a0',
];
// Size slider ranges per tool [min, max, step]. Eraser is in screen px.
const SIZE_RANGES = { pen: [0.6, 14, 0.1], pencil: [0.6, 10, 0.1], hl: [4, 44, 1], eraser: [4, 64, 1], text: [10, 60, 1] };
const SIZE_DOTS = [6, 10, 15];
const isInkTool = (t) => t === 'pen' || t === 'pencil' || t === 'hl';
const HOLD_MS = 550;      // draw, then hold: snap to a shape
const HOLD_SLOP = 7;      // the pen may drift this many px while "holding still"
const WHEEL_MS = 420;     // press and hold without moving: tool wheel

let stage, cvMain, cvInk, cvOv, liveLayer, ctxMain, ctxInk, ctxOv;
let selMenu, pasteMenu, textEd, banner, toastEl, pageInd, imageInput;
let onCloseCb = () => {};
let clipboard = null; // { strokes, items, bbox } – kept while the app is open, works across notes
let toastTimer = 0;

// ---------------------------------------------------------------------------
// Setup

export function initEditor({ onClose }) {
  onCloseCb = onClose;
  stage = $('stage');
  cvMain = $('cv-main');
  cvInk = $('cv-ink');
  cvOv = $('cv-overlay');
  liveLayer = $('live-layer');
  selMenu = $('sel-menu');
  pasteMenu = $('paste-menu');
  textEd = $('text-editor');
  banner = $('banner');
  toastEl = $('toast');
  pageInd = $('page-ind');
  imageInput = $('image-file');
  ctxMain = cvMain.getContext('2d', { alpha: false });
  ctxInk = cvInk.getContext('2d', { desynchronized: true });
  ctxOv = cvOv.getContext('2d', { desynchronized: true });

  Object.assign(api, {
    requestRender, render, scheduleOverlay, clearSelection, updateUndoButtons, endTextEdit,
    jumpToPage, toast, showBanner, hideBanner, setTool, getSelectionObjects, refreshToolbar: renderToolbar,
  });

  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerup', onPointerUp);
  stage.addEventListener('pointercancel', onPointerUp);
  // Safety net: if iPadOS loses a "lifted" event, the pointer still loses capture.
  stage.addEventListener('lostpointercapture', (e) => setTimeout(() => releaseLostPointer(e), 0));
  stage.addEventListener('pointerleave', (e) => {
    if (e.pointerType !== 'touch' && !st.action && (st.cursor || st.hover)) {
      st.cursor = null;
      st.hover = null;
      scheduleOverlay();
    }
  });
  stage.addEventListener('wheel', onWheel, { passive: false });
  // Stop iOS from scrolling, zooming or showing the magnifier while writing.
  const block = (e) => {
    if (!e.target.closest('.stage-ui')) e.preventDefault();
  };
  stage.addEventListener('touchstart', block, { passive: false });
  stage.addEventListener('touchmove', block, { passive: false });
  stage.addEventListener('contextmenu', (e) => {
    if (!e.target.closest('.text-editor')) e.preventDefault();
  });

  new ResizeObserver(() => st.open && resize(false)).observe(stage);
  onImageReady(() => {
    clearPictures(); // a picture finished loading: page pictures need it
    if (st.open) requestRender();
  });

  document.querySelectorAll('#editor .tool').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
  $('tool-image').addEventListener('click', openImagePanel);
  imageInput.addEventListener('change', onImagePicked);
  $('btn-back').addEventListener('click', close);
  $('btn-pages').addEventListener('click', togglePagesPanel);
  $('btn-undo').addEventListener('click', undo);
  $('btn-redo').addEventListener('click', redo);
  $('btn-share').addEventListener('click', openShare);
  $('btn-menu').addEventListener('click', openMenu);
  $('nb-title').addEventListener('click', renameNote);
  // Keep the keyboard open when tapping a colour/size while typing.
  $('tool-opts').addEventListener('pointerdown', (e) => {
    if (st.editing && !e.target.closest('label')) e.preventDefault();
  });

  $('text-handle').addEventListener('pointerdown', startTextResize);
  textEd.addEventListener('input', () => {
    if (st.editing) positionTextEditor();
  });
  textEd.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') endTextEdit();
  });
  textEd.addEventListener('blur', () => setTimeout(() => !st.resizingText && document.activeElement !== textEd && endTextEdit(), 0));

  window.addEventListener('keydown', onKey);
  window.addEventListener('themechange', () => {
    if (!st.open) return;
    render();
    renderToolbar();
    api.onPagesChanged?.();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      resetInput();
      flush();
    }
  });
  window.addEventListener('pagehide', () => flush());

  initPagesPanel();
  initRecorder();
  initStudy();
  initPen();
  initDiagnostics(() => {
    if (!st.open) return { screen: 'library' };
    const pi = currentPageIndex();
    return {
      tool: settings.tool, doing: st.action ? st.action.type : st.gesture ? 'gesture' : 'idle',
      page: `${pi + 1}/${st.pages.length}`, strokes: st.pages[pi]?.strokes.length ?? 0,
      zoom: st.cam.z.toFixed(2), fingers: st.touches.size, pics: pictures.size,
    };
  }, () => st.open && resetInput()); // after an unexpected error, never stay stuck
}

export async function openNotebook(id) {
  const nb = await db.getNotebook(id);
  if (!nb) return onCloseCb();
  let pages = await db.getPages(nb);
  Object.assign(st, {
    nb, pages, undo: [], redo: [], action: null, gesture: null, selection: null, cursor: null, mousePan: null,
    editing: null, cardDraft: null,
  });
  if (!pages.length) {
    const p = newPage();
    st.pages = pages = [p];
    await db.putPage(p);
  }
  nb.pageIds = pages.map((p) => p.id);
  st.touches.clear();
  st.dirty.clear();
  st.ver.clear();
  clearPictures();
  st.nbDirty = false;
  $('nb-title').textContent = nb.name;
  hideBanner();
  st.open = true;
  st.w = 0;
  resize(true);
  renderToolbar();
  updateUndoButtons();
  api.onNoteOpened?.();
}

async function close() {
  closePopover();
  clearPictures();
  closeWheel();
  endTextEdit();
  if (st.action) cancelAction();
  stopMomentum();
  if (st.rec) await stopRecording();
  unloadPlayer();
  await flush();
  st.open = false;
  st.nb = null;
  st.pages = [];
  st.undo = [];
  st.redo = [];
  st.cardDraft = null;
  selMenu.hidden = true;
  pasteMenu.hidden = true;
  onCloseCb();
}

// ---------------------------------------------------------------------------
// View

function resize(fit) {
  const r = stage.getBoundingClientRect();
  if (!r.width || !r.height) return;
  if (!fit && r.width === st.w && r.height === st.h && r.left === st.left && r.top === st.top) return;
  if (st.action) finishAction(); // never mix points from before and after a view change
  const hadView = st.w > 0;
  const wasFit = Math.abs(st.cam.z - st.fitZ) < 1e-3;
  const cx = st.cam.x + st.w / 2 / st.cam.z;
  const cy = st.cam.y + st.h / 2 / st.cam.z;
  st.w = r.width;
  st.h = r.height;
  st.left = r.left;
  st.top = r.top;
  st.dpr = Math.min(window.devicePixelRatio || 1, 3);
  for (const cv of [cvMain, cvInk, cvOv]) {
    cv.width = Math.round(st.w * st.dpr);
    cv.height = Math.round(st.h * st.dpr);
  }
  st.fitZ = Math.min((st.w - MARGIN * 2) / PAGE_W, 1.6);
  if (fit || !hadView) {
    st.cam.z = st.fitZ;
    st.cam.x = 0;
    st.cam.y = -MARGIN / st.fitZ;
  } else {
    if (wasFit) st.cam.z = st.fitZ;
    st.cam.z = clamp(st.cam.z, zMin(), zMax());
    st.cam.x = cx - st.w / 2 / st.cam.z;
    st.cam.y = cy - st.h / 2 / st.cam.z;
  }
  clampCam();
  render();
  placeDock();
}

function jumpToPage(i) {
  stopMomentum();
  st.cam.y = pageTop(i) - MARGIN / st.cam.z;
  clampCam();
  render();
}

function requestRender() {
  if (!st.renderQueued) {
    st.renderQueued = true;
    requestAnimationFrame(render);
  }
}

function render() {
  st.renderQueued = false;
  noteFrame();
  if (!st.open) return;
  const c = ctxMain, z = st.cam.z;
  c.setTransform(1, 0, 0, 1, 0, 0);
  const dark = isDark();
  c.fillStyle = bgColor();
  c.fillRect(0, 0, cvMain.width, cvMain.height);
  const vx0 = st.cam.x, vx1 = vx0 + st.w / z, vy0 = st.cam.y, vy1 = vy0 + st.h / z;
  const sel = st.selection;
  const fade = st.play ? { rec: st.play.id, t: st.play.audio.currentTime * 1000 } : null;
  const hideId = st.editing ? st.editing.item.id : null;
  const moving = isMoving();
  for (let i = 0; i < st.pages.length; i++) {
    const top = pageTop(i);
    if (top > vy1 || top + PAGE_H < vy0) continue;
    setPageTransform(c, i);
    c.fillStyle = dark ? 'rgba(0,0,0,0.35)' : 'rgba(0,0,0,0.05)';
    c.fillRect(-2 / z, -1 / z, PAGE_W + 4 / z, PAGE_H + 4 / z);
    c.fillStyle = dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.07)';
    c.fillRect(-1 / z, 0, PAGE_W + 2 / z, PAGE_H + 2 / z);
    const page = st.pages[i];
    // While scrolling or zooming, paint a ready-made picture of the page instead
    // of redrawing every stroke each frame. Drawn sharp again once you stop.
    const special = fade || (sel && sel.pageId === page.id) || (st.editing && st.editing.pageId === page.id);
    if (moving && !special) {
      const pc = pagePicture(page, z, dark);
      if (pc) {
        c.drawImage(pc.cv, 0, 0, PAGE_W, PAGE_H);
        continue;
      }
    }
    // While a selection is being dragged it is drawn on the overlay instead,
    // unclipped, so it can be carried across to another page.
    const dragging = st.action && ['move', 'scale', 'rotate'].includes(st.action.type);
    drawPage(c, page, st.nb, z, [vx0, vy0 - top, vx1, vy1 - top], {
      sel: sel && sel.pageId === page.id ? (dragging ? { ...sel, ghost: true } : sel) : null,
      fade,
      hideId,
    });
  }
  pageInd.textContent = `${currentPageIndex() + 1} / ${st.pages.length}`;
  positionSelMenu();
  positionTextEditor();
  if (st.selection || st.cursor) drawOverlay();
  api.afterRender?.();
}

// ---- Page pictures for smooth scrolling and zooming

const pictures = new Map(); // pageId -> { cv, z, dpr, dark, ver, paper }
// Kept small: Safari on iPad has a tight canvas-memory budget.
const MAX_PICTURES = 4;
const MAX_TOTAL_PX = 12e6;  // ~48 MB for all of them together
const MAX_PICTURE_PX = 6e6; // ~24 MB each; bigger (very zoomed-in) pages are drawn directly

function isMoving() {
  return !!(st.gesture || st.momentum || st.mousePan || st.wheelAt ||
    (st.action && st.action.type === 'hand' && st.action.moved));
}

const isZooming = () => !!((st.gesture && st.touches.size >= 2) || st.zoomingWheel);

function pictureKey(page, dark) {
  return `${st.ver.get(page.id) || 0}|${dark ? 1 : 0}|${st.nb.paper}|${st.nb.paperColor}|${st.dpr}`;
}

function pagePicture(page, z, dark) {
  const key = pictureKey(page, dark);
  let e = pictures.get(page.id);
  if (e && e.key === key) {
    // While pinching, a slightly blurry stretched picture is fine: it's redrawn sharp after.
    if (Math.abs(e.z - z) < 1e-6 || isZooming()) {
      pictures.delete(page.id);
      pictures.set(page.id, e); // most recently used
      return e;
    }
  }
  const w = Math.round(PAGE_W * z * st.dpr), h = Math.round(PAGE_H * z * st.dpr);
  if (w * h > MAX_PICTURE_PX) return e && e.key === key ? e : null;
  let cv = e ? e.cv : null;
  pictures.delete(page.id);
  // Stay inside a total memory budget: free the least recently used pictures.
  let total = w * h;
  for (const p of pictures.values()) total += p.cv.width * p.cv.height;
  while (pictures.size && (pictures.size >= MAX_PICTURES || total > MAX_TOTAL_PX)) {
    const [oldId, old] = pictures.entries().next().value;
    pictures.delete(oldId);
    total -= old.cv.width * old.cv.height;
    if (!cv) cv = old.cv; // reuse its canvas
    else old.cv.width = old.cv.height = 0;
  }
  if (!cv) cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const pctx = cv.getContext('2d', { alpha: false });
  if (!pctx) {
    // Out of canvas memory: drop the cache and draw pages directly instead.
    cv.width = cv.height = 0;
    clearPictures();
    return null;
  }
  pctx.setTransform(z * st.dpr, 0, 0, z * st.dpr, 0, 0);
  drawPage(pctx, page, st.nb, z, null, {});
  e = { cv, z, key };
  pictures.set(page.id, e);
  return e;
}

/** After a pen stroke is added, paint it onto the page picture too so it stays valid. */
function addStrokeToPicture(page, stroke, oldKey) {
  const e = pictures.get(page.id);
  if (!e || e.key !== oldKey) return;
  const pctx = e.cv.getContext('2d', { alpha: false });
  pctx.setTransform(e.z * st.dpr, 0, 0, e.z * st.dpr, 0, 0);
  drawInkStroke(pctx, stroke);
  e.key = pictureKey(page, isDark());
}

function clearPictures() {
  for (const e of pictures.values()) e.cv.width = e.cv.height = 0;
  pictures.clear();
}

function scheduleOverlay() {
  if (!st.ovQueued) {
    st.ovQueued = true;
    requestAnimationFrame(drawOverlay);
  }
}

function selRect(sel) {
  const { ox, oy, dx, dy, s } = sel.tf, b = sel.bbox;
  return [ox + (b[0] - ox) * s + dx, oy + (b[1] - oy) * s + dy, ox + (b[2] - ox) * s + dx, oy + (b[3] - oy) * s + dy];
}

function drawOverlay() {
  st.ovQueued = false;
  noteFrame();
  if (!st.open) return;
  const c = ctxOv, z = st.cam.z, a = st.action;
  c.setTransform(1, 0, 0, 1, 0, 0);

  if (a && a.type === 'ink' && !a.snapped) {
    // While writing, only clear the small area the stroke's tail used last frame
    // instead of the whole screen (much less work per frame on a 120 Hz iPad).
    if (st.ovRect) c.clearRect(...st.ovRect);
    else c.clearRect(0, 0, cvOv.width, cvOv.height);
    setPageTransform(c, a.page);
    c.save();
    c.beginPath();
    c.rect(0, 0, PAGE_W, PAGE_H);
    c.clip();
    c.fillStyle = inkFill(c, a.stroke, inkColor(a.stroke.color));
    const bb = a.live.drawTail(c, a.pred);
    c.restore();
    if (bb) {
      const p0 = toScreen(a.page, bb[0], bb[1]), p1 = toScreen(a.page, bb[2], bb[3]), d = st.dpr;
      const x = Math.floor(p0.x * d) - 4, y = Math.floor(p0.y * d) - 4;
      st.ovRect = [x, y, Math.ceil(p1.x * d) + 4 - x, Math.ceil(p1.y * d) + 4 - y];
    }
    return;
  }
  st.ovRect = null;
  c.clearRect(0, 0, cvOv.width, cvOv.height);
  if (a && a.type === 'ink') return; // snapped shape: drawn on the ink layer

  const blue = isDark() ? '#6b97ff' : '#2457d6';
  if (a && a.type === 'lasso' && a.pts.length > 2) {
    setPageTransform(c, a.page);
    c.beginPath();
    c.moveTo(a.pts[0], a.pts[1]);
    for (let i = 2; i < a.pts.length; i += 2) c.lineTo(a.pts[i], a.pts[i + 1]);
    c.closePath();
    c.fillStyle = 'rgba(36,87,214,0.07)';
    c.fill();
    c.setLineDash([6 / z, 5 / z]);
    c.lineWidth = 1.5 / z;
    c.strokeStyle = blue;
    c.stroke();
    c.setLineDash([]);
  }

  if (a && a.type === 'tape') {
    setPageTransform(c, a.page);
    const x = Math.min(a.x0, a.x1), y = Math.min(a.y0, a.y1);
    c.fillStyle = settings.tools.tape.color;
    c.globalAlpha = 0.75;
    c.fillRect(x, y, Math.abs(a.x1 - a.x0), Math.abs(a.y1 - a.y0));
    c.globalAlpha = 1;
  }

  const sel = st.selection;
  if (sel) {
    const i = pageIndexById(sel.pageId);
    if (i >= 0) {
      setPageTransform(c, i);
      if (a && ['move', 'scale', 'rotate'].includes(a.type)) {
        // The dragged objects themselves, not clipped to their page.
        const o = getSelectionObjects();
        drawObjects(c, o.strokes, o.items, z, null, { sel });
      }
      const pad = 6 / z, r = selRect(sel);
      const rot = sel.tf.rot || 0;
      const mx = (r[0] + r[2]) / 2, my = (r[1] + r[3]) / 2;
      const knob = isDark() ? '#232327' : '#fff';
      c.save();
      if (rot) {
        // While turning, the box turns with the selection.
        c.translate(mx, my);
        c.rotate(rot);
        c.translate(-mx, -my);
      }
      c.setLineDash([6 / z, 5 / z]);
      c.lineWidth = 1.5 / z;
      c.strokeStyle = blue;
      c.fillStyle = 'rgba(36,87,214,0.05)';
      c.beginPath();
      c.rect(r[0] - pad, r[1] - pad, r[2] - r[0] + pad * 2, r[3] - r[1] + pad * 2);
      c.fill();
      c.stroke();
      c.setLineDash([]);
      // Stem up to the rotate handle.
      c.beginPath();
      c.moveTo(mx, r[1] - pad);
      c.lineTo(mx, r[1] - pad - (ROTATE_GAP - 11) / z);
      c.lineWidth = 1.5 / z;
      c.stroke();
      // Resize handle (bottom-right corner).
      c.beginPath();
      c.arc(r[2] + pad, r[3] + pad, 8 / z, 0, Math.PI * 2);
      c.fillStyle = knob;
      c.fill();
      c.lineWidth = 2 / z;
      c.strokeStyle = blue;
      c.stroke();
      c.restore();

      // Rotate handle: a round knob with a turning arrow.
      const [hx, hy] = rotateHandlePos(sel);
      const R = 11 / z;
      c.beginPath();
      c.arc(hx, hy, R, 0, Math.PI * 2);
      c.fillStyle = a && a.type === 'rotate' ? blue : knob;
      c.fill();
      c.lineWidth = 2 / z;
      c.strokeStyle = blue;
      c.stroke();
      const ic = a && a.type === 'rotate' ? '#fff' : blue;
      c.beginPath();
      c.arc(hx, hy, 5 / z, -Math.PI * 0.85, Math.PI * 0.55);
      c.strokeStyle = ic;
      c.lineWidth = 1.7 / z;
      c.stroke();
      const ex = hx + Math.cos(Math.PI * 0.55) * (5 / z), ey = hy + Math.sin(Math.PI * 0.55) * (5 / z);
      c.beginPath();
      c.moveTo(ex - 3.2 / z, ey - 0.6 / z);
      c.lineTo(ex, ey);
      c.lineTo(ex + 0.4 / z, ey - 3.4 / z);
      c.stroke();

      // Angle read-out while turning.
      if (a && a.type === 'rotate') {
        let deg = Math.round((rot * 180) / Math.PI);
        if (deg > 180) deg -= 360;
        const label = `${deg}°`;
        c.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
        const p = toScreen(i, hx, hy);
        c.font = '600 13px -apple-system, "Segoe UI", Roboto, sans-serif';
        const tw = c.measureText(label).width + 16;
        c.fillStyle = 'rgba(28,28,33,0.85)';
        c.beginPath();
        c.roundRect ? c.roundRect(p.x - tw / 2, p.y - 46, tw, 24, 12) : c.rect(p.x - tw / 2, p.y - 46, tw, 24);
        c.fill();
        c.fillStyle = '#fff';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText(label, p.x, p.y - 34);
        c.textAlign = 'start';
      }
    }
  }

  if (st.cursor && settings.tool === 'eraser') {
    c.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
    c.beginPath();
    c.arc(st.cursor.x, st.cursor.y, settings.tools.eraser.size, 0, Math.PI * 2);
    c.fillStyle = isDark() ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.35)';
    c.fill();
    c.lineWidth = 1.5;
    c.strokeStyle = isDark() ? 'rgba(240,240,245,0.7)' : 'rgba(40,40,50,0.6)';
    c.stroke();
  } else if (st.hover && !a && isInkTool(settings.tool)) {
    // Pencil hover preview: a soft dot the size and colour of the stroke.
    const t = settings.tools[settings.tool];
    const r = Math.max(2, (t.size / 2) * st.cam.z);
    c.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
    c.beginPath();
    c.arc(st.hover.x, st.hover.y, r, 0, Math.PI * 2);
    c.globalAlpha = settings.tool === 'hl' ? 0.35 : 0.5;
    c.fillStyle = inkColor(t.color);
    c.fill();
    c.globalAlpha = 1;
    c.lineWidth = 1;
    c.strokeStyle = isDark() ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.25)';
    c.stroke();
  }
}

function clearInkLayer() {
  ctxInk.setTransform(1, 0, 0, 1, 0, 0);
  ctxInk.clearRect(0, 0, cvInk.width, cvInk.height);
}

// ---------------------------------------------------------------------------
// Pointer input

// The live-ink canvas keeps one saved state (its page clip) per stroke. Counted,
// so a stroke that ended oddly can never leave clips piled up (which would hide
// everything drawn after it).
let inkDepth = 0;

function inkRestore() {
  while (inkDepth > 0) {
    ctxInk.restore();
    inkDepth--;
  }
}

function inkSave() {
  inkRestore();
  ctxInk.save();
  inkDepth = 1;
}

function capture(e) {
  try {
    stage.setPointerCapture(e.pointerId);
  } catch {
    /* pointer already gone */
  }
}

// Pressure sensitivity: "light" makes a gentle touch thicker, "firm" needs more force.
const CURVES = { light: 0.6, normal: 1, firm: 1.5 };

function pressureOf(e) {
  if (e.pointerType !== 'pen') return 0.5;
  const p = e.pressure > 0 ? e.pressure : 0.25;
  const k = CURVES[settings.pressureCurve] || 1;
  return k === 1 ? p : Math.pow(p, k);
}

// Palm protection. A palm resting near your writing lands and lifts like a
// finger tap; these rules stop it from triggering undo/redo or scrolling.
// Kept short so a quick double-tap or two-finger undo right after writing still works.
const MULTI_TAP_QUIET_MS = 450; // two/three-finger taps this soon after the Pencil are ignored
const ONE_TAP_QUIET_MS = 180;   // one-finger taps (double-tap, tape) this soon are ignored
const PEN_IGNORE_MS = 120;      // touches landing this soon after the Pencil lifts are ignored
// Safari on iPad reports a normal fingertip as roughly 40–60 px wide, so only
// clearly larger contacts count as a palm.
const PALM_SIZE = 110;

const isPalm = (e) => (e.width || 0) > PALM_SIZE && (e.height || 0) > PALM_SIZE;
const penRecently = (ms) => performance.now() - (st.lastPen || -1e9) < ms;

/**
 * Recovers from a pointer whose "lifted" event never arrived (iPadOS can drop it
 * after a system swipe, a notification or Scribble). Without this the app keeps
 * thinking the pen is still down and ignores all writing and scrolling.
 */
function recoverStuckInput(e) {
  const a = st.action;
  if (a) {
    // A pointer can't go down twice: if it does, its "lifted" was lost.
    const again = a.pointerId === e.pointerId;
    const samePen = e.pointerType !== 'touch' && a.pointerType === e.pointerType; // only one pen/mouse can be down
    const newTouch = e.pointerType === 'touch' && e.isPrimary && a.pointerType === 'touch';
    const silentPen = e.pointerType === 'touch' && a.pointerType === 'pen' && performance.now() - (a.lastEv || a.t0) > STUCK_MS;
    if (again || samePen || newTouch || silentPen) {
      logEvent('recover', `lost lift (${a.type}, ${again ? 'same pointer' : samePen ? 'new pen' : newTouch ? 'new finger' : 'quiet pen'})`);
      finishAction();
    }
  }
  if (st.touches.has(e.pointerId)) st.touches.delete(e.pointerId);
  // The first finger of a new touch: any fingers we still remember are gone.
  if (e.pointerType === 'touch' && e.isPrimary && (st.touches.size || st.gesture)) {
    logEvent('recover', `${st.touches.size} stale finger(s)`);
    st.touches.clear();
    st.gesture = null;
  }
  if (st.wheel && st.wheel.pointerId === e.pointerId) st.wheel.pointerId = null;
}

function releaseLostPointer(e) {
  const a = st.action;
  if (a && a.pointerId === e.pointerId) {
    logEvent('recover', `lost capture (${a.type})`);
    finishAction();
  }
  else if (st.touches.has(e.pointerId)) {
    st.touches.delete(e.pointerId);
    if (st.gesture && !st.touches.size) endGesture(true);
  }
}

/** Forget every pointer (the app was hidden mid-stroke). */
function resetInput() {
  if (st.action) finishAction();
  st.touches.clear();
  st.gesture = null;
  st.mousePan = null;
  stopMomentum();
  if (isWheelOpen()) closeWheel();
}

const STUCK_MS = 1500; // a pen stroke with no events for this long is treated as lifted

function onPointerDown(e) {
  if (e.pointerType === 'pen') st.lastPen = performance.now();
  if (!st.open || e.target.closest('.stage-ui')) return;
  recoverStuckInput(e);
  if (closedByThis(e)) return; // this tap only closed a colour/size panel
  stopMomentum();
  pasteMenu.hidden = true;
  const p = local(e);

  if (e.pointerType === 'touch') {
    // Palm rejection: while the pen is down (or just lifted), fingers do nothing.
    if (st.action && st.action.pointerType !== 'touch') return;
    if (!settings.fingerDraw && penRecently(PEN_IGNORE_MS)) return;
    capture(e);
    if (!st.touches.size && !st.gesture) st.palmSeen = false; // a fresh touch sequence
    st.touches.set(e.pointerId, p);
    if (isPalm(e)) st.palmSeen = true;
    if (settings.fingerDraw && st.touches.size === 1 && !st.gesture) {
      startAction(e, p);
      return;
    }
    let cancelled = false;
    if (st.action) {
      cancelAction(); // a second finger turns a finger stroke into a pinch
      cancelled = true;
    }
    beginGesture();
    if (cancelled) st.gesture.moved = true;
    return;
  }

  // A tap away from an open tool wheel just closes it.
  if (isWheelOpen()) {
    closeWheel();
    return;
  }

  if (e.pointerType === 'mouse' && e.button === 2) {
    openWheel(p.x, p.y); // right-click opens the tool wheel
    return;
  }
  if (e.pointerType === 'mouse' && e.button !== 0) {
    capture(e);
    st.mousePan = { id: e.pointerId, x: p.x, y: p.y, cx: st.cam.x, cy: st.cam.y };
    return;
  }

  if (st.action) return;
  // The pen landed: any finger gesture in progress is probably the palm.
  st.gesture = null;
  st.touches.clear();
  st.hover = null;
  capture(e);
  // Styluses with an eraser end (Surface, Wacom…) erase while it's used.
  startAction(e, p, e.pointerType === 'pen' && e.buttons & 32 ? 'eraser' : null);

  // Press and hold the pen without moving: open the tool wheel right there.
  const a = st.action;
  if (a && e.pointerType === 'pen' && settings.holdMenu && !['move', 'scale', 'rotate'].includes(a.type)) {
    a.wheelTimer = setTimeout(() => {
      if (st.action !== a || a.moved || a.snapped) return;
      cancelAction();
      openWheel(p.x, p.y, e.pointerId);
    }, WHEEL_MS);
  }
}

function onPointerMove(e) {
  if (e.pointerType === 'pen') st.lastPen = performance.now();
  if (!st.open) return;
  if (st.wheel && st.wheel.pointerId === e.pointerId) return wheelMove(e);
  const a = st.action;
  if (st.touches.has(e.pointerId) && !(a && a.pointerId === e.pointerId)) {
    st.touches.set(e.pointerId, local(e));
    if (isPalm(e)) st.palmSeen = true;
    if (st.gesture) moveGesture();
    return;
  }
  if (st.mousePan && e.pointerId === st.mousePan.id) {
    const p = local(e), m = st.mousePan;
    st.cam.x = m.cx - (p.x - m.x) / st.cam.z;
    st.cam.y = m.cy - (p.y - m.y) / st.cam.z;
    clampCam();
    requestRender();
    return;
  }
  if (a && a.pointerId === e.pointerId) {
    a.lastEv = performance.now();
    if (e.pointerType === 'pen' && e.buttons === 0 && e.pressure === 0) {
      logEvent('recover', 'pen hovering mid-stroke');
      finishAction(); // pen is hovering: its "lifted" event was lost
      return;
    }
  }
  if (!a || a.pointerId !== e.pointerId) {
    // Hover (mouse, or Apple Pencil hover on supported iPads): eraser ring, or a
    // preview dot showing where the pen will write and how thick.
    if (e.pointerType !== 'touch' && !st.wheel) {
      if (settings.tool === 'eraser') st.cursor = local(e);
      else if (isInkTool(settings.tool)) st.hover = local(e);
      else st.hover = null;
      scheduleOverlay();
    }
    return;
  }

  const co = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
  const list = co && co.length ? co : [e];
  const lp = local(e);
  a.moved = a.moved || Math.hypot(lp.x - a.downX, lp.y - a.downY) > 6;

  if (a.type === 'hand') {
    if (!a.moved) return;
    st.cam.x = a.cam0.x - (lp.x - a.downX) / st.cam.z;
    st.cam.y = a.cam0.y - (lp.y - a.downY) / st.cam.z;
    clampCam();
    const now = performance.now(), dt = now - a.lastT;
    if (dt > 0) {
      a.vx = a.vx * 0.4 + ((lp.x - a.lastX) / dt) * 0.6;
      a.vy = a.vy * 0.4 + ((lp.y - a.lastY) / dt) * 0.6;
    }
    a.lastX = lp.x;
    a.lastY = lp.y;
    a.lastT = now;
    requestRender();
    return;
  }

  if (a.type === 'ink') {
    const top = pageTop(a.page);
    if (a.snapped) {
      // Keep reshaping the snapped shape until the pen lifts.
      const w = toWorld(lp);
      a.stroke.pts = shapeToFlat(adjustShape(a.shape, a.shapeFrom, { x: w.x, y: w.y - top }));
      invalidateGeom(a.stroke);
      drawSnapped(a);
      return;
    }
    for (const ev of list) {
      const w = toWorld(local(ev));
      a.live.add(w.x, w.y - top, pressureOf(ev));
    }
    a.live.drawStable(ctxInk);
    a.pred = [];
    const pr = e.getPredictedEvents ? e.getPredictedEvents() : null;
    if (pr && pr.length) {
      const tip = { x: a.live.tipX, y: a.live.tipY };
      const maxJump = 40 / st.cam.z;
      for (const ev of pr) {
        const w = toWorld(local(ev));
        const q = { x: w.x, y: w.y - top };
        if (Math.hypot(q.x - tip.x, q.y - tip.y) > maxJump) break;
        a.pred.push(q);
      }
    }
    // Draw-and-hold: if the pen rests, snap the stroke to a clean shape.
    if (settings.shapeSnap && Math.hypot(lp.x - a.holdX, lp.y - a.holdY) > HOLD_SLOP) {
      a.holdX = lp.x;
      a.holdY = lp.y;
      clearTimeout(a.holdTimer);
      a.holdTimer = setTimeout(() => snapNow(a), HOLD_MS);
    }
    scheduleOverlay();
  } else if (a.type === 'erase') {
    if (!a.moved) {
      st.cursor = lp;
      scheduleOverlay();
      return;
    }
    for (const ev of list) {
      const w = toWorld(local(ev));
      eraseAlong(a.last, w, a);
      a.last = w;
    }
    st.cursor = lp;
    scheduleOverlay();
  } else if (a.type === 'lasso') {
    const top = pageTop(a.page), minD = 2 / st.cam.z;
    for (const ev of list) {
      const w = toWorld(local(ev));
      const n = a.pts.length;
      if (Math.hypot(w.x - a.pts[n - 2], w.y - top - a.pts[n - 1]) >= minD) a.pts.push(w.x, w.y - top);
    }
    scheduleOverlay();
  } else if (a.type === 'move') {
    const w = toWorld(lp);
    st.selection.tf.dx = w.x - a.start.x;
    st.selection.tf.dy = w.y - a.start.y;
    requestRender();
  } else if (a.type === 'rotate') {
    const w = toWorld(lp), top = pageTop(a.page), tf = st.selection.tf;
    let ang = Math.atan2(w.y - top - tf.cy, w.x - tf.cx) - a.a0;
    // Gently snap to straight angles (every 45°) when close.
    const step = Math.PI / 4, near = Math.round(ang / step) * step;
    if (Math.abs(ang - near) < (4 * Math.PI) / 180) ang = near;
    tf.rot = ang;
    requestRender();
  } else if (a.type === 'scale') {
    const w = toWorld(lp), top = pageTop(a.page), tf = st.selection.tf;
    const d = Math.hypot(w.x - tf.ox, w.y - top - tf.oy);
    tf.s = clamp(d / a.d0, 0.15, 8);
    requestRender();
  } else if (a.type === 'tape') {
    const w = toWorld(lp);
    a.x1 = clamp(w.x, 0, PAGE_W);
    a.y1 = clamp(w.y - pageTop(a.page), 0, PAGE_H);
    scheduleOverlay();
  }
}

function onPointerUp(e) {
  if (e.pointerType === 'pen') st.lastPen = performance.now();
  if (!st.open) return;
  if (st.wheel && st.wheel.pointerId === e.pointerId) return wheelUp(e);
  const a = st.action;
  if (st.touches.has(e.pointerId) && !(a && a.pointerId === e.pointerId)) {
    const last = st.touches.get(e.pointerId);
    st.touches.delete(e.pointerId);
    if (st.gesture) {
      if (st.touches.size) beginGesture();
      else endGesture(e.type === 'pointercancel', last);
    }
    return;
  }
  if (st.mousePan && e.pointerId === st.mousePan.id) {
    st.mousePan = null;
    requestRender();
    return;
  }
  if (!a || a.pointerId !== e.pointerId) return;
  st.touches.delete(e.pointerId);
  finishAction();
  if (e.pointerType === 'touch') st.cursor = null;
}

function onWheel(e) {
  e.preventDefault();
  if (!st.open || st.action) return;
  stopMomentum();
  // Scrolling with a wheel/trackpad counts as moving; redraw sharp once it stops.
  st.wheelAt = performance.now();
  st.zoomingWheel = e.ctrlKey;
  clearTimeout(st.wheelTimer);
  st.wheelTimer = setTimeout(() => {
    st.wheelAt = 0;
    st.zoomingWheel = false;
    requestRender();
  }, 180);
  if (e.ctrlKey) {
    const p = local(e), w = toWorld(p);
    st.cam.z = clamp(st.cam.z * Math.exp(-e.deltaY * 0.01), zMin(), zMax());
    st.cam.x = w.x - p.x / st.cam.z;
    st.cam.y = w.y - p.y / st.cam.z;
  } else {
    const k = e.deltaMode === 1 ? 16 : 1;
    st.cam.x += (e.deltaX * k) / st.cam.z;
    st.cam.y += (e.deltaY * k) / st.cam.z;
  }
  clampCam();
  requestRender();
}

function onKey(e) {
  if (!st.open || document.querySelector('dialog[open]') || !$('review').hidden) return;
  if (e.target.closest && e.target.closest('input, textarea')) return;
  const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (mod && k === 'z') {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
  } else if (mod && k === 'y') {
    e.preventDefault();
    redo();
  } else if (mod && (k === 'c' || k === 'x') && st.selection) {
    e.preventDefault();
    selectionAction(k === 'c' ? 'copy' : 'cut');
  } else if (mod && k === 'v' && clipboard) {
    e.preventDefault();
    const i = currentPageIndex();
    paste(i, PAGE_W / 2 - (clipboard.bbox[2] - clipboard.bbox[0]) / 2, st.cam.y - pageTop(i) + st.h / 2 / st.cam.z);
  } else if (!mod) {
    const map = { v: 'hand', p: 'pen', n: 'pencil', h: 'hl', e: 'eraser', l: 'lasso', t: 'text' };
    if (map[k]) setTool(map[k]);
    else if (k === 'x') swapToPrevious();
    else if ((e.key === 'Delete' || e.key === 'Backspace') && st.selection) selectionAction('delete');
    else if (e.key === 'Escape') {
      closeWheel();
      clearSelection();
    }
  }
}

// ---------------------------------------------------------------------------
// Tool actions

function startAction(e, p, toolOverride = null) {
  const w = toWorld(p);
  const base = { pointerId: e.pointerId, pointerType: e.pointerType, downX: p.x, downY: p.y, t0: performance.now(), moved: false };
  const tool = toolOverride || settings.tool;
  const page = pageIndexAt(w.y);
  const lx = w.x, ly = w.y - pageTop(page);

  if (st.editing) {
    endTextEdit();
    if (tool === 'text') return; // a tap outside just finishes typing
  }

  // Placing a tracing photo: drag it, resize or rotate it; a tap elsewhere finishes.
  if (st.selection && st.selection.mode === 'trace') {
    if (grabSelection(base, w)) return;
    clearSelection();
    return;
  }

  if (tool === 'hand') {
    // Something picked with the hand? Drag it to move, drag its corner to resize.
    if (grabSelection(base, w)) return;
    st.action = { ...base, type: 'hand', cam0: { ...st.cam }, lastX: p.x, lastY: p.y, lastT: performance.now(), vx: 0, vy: 0 };
    return;
  }
  stage.classList.add('drawing'); // marks "pen busy" (the dock stays fully visible)

  if (isInkTool(tool)) {
    clearSelection();
    const t = settings.tools[tool];
    // Pencil strokes are pen strokes with a graphite look, so erasing,
    // recolouring and everything else treat them the same.
    const stroke = { id: uid(), tool: tool === 'hl' ? 'hl' : 'pen', color: t.color, size: t.size, pts: [] };
    if (stroke.tool === 'pen') {
      if (!settings.pressure || e.pointerType !== 'pen') stroke.np = 1;
      if (tool === 'pencil') stroke.style = 'pencil';
      else if (t.style && t.style !== 'pen' && t.style !== 'pencil') stroke.style = t.style;
      if (t.smooth != null && t.smooth !== DEFAULT_SMOOTH) stroke.sm = t.smooth;
      if (t.alpha != null && t.alpha < 1) stroke.alpha = t.alpha;
      if (tool === 'pencil') stroke.alpha = Math.round((t.alpha ?? 1) * 85) / 100; // graphite is never fully black
    }
    if (st.rec) {
      stroke.rec = st.rec.id;
      stroke.t = Date.now() - st.rec.start;
    }
    const live = new LiveStroke(stroke);
    live.add(lx, ly, pressureOf(e));
    st.action = { ...base, type: 'ink', page, stroke, live, pred: [], holdX: p.x, holdY: p.y, holdTimer: 0 };
    if (settings.shapeSnap) st.action.holdTimer = setTimeout(() => snapNow(st.action), HOLD_MS);
    liveLayer.classList.toggle('hl', tool === 'hl');
    liveLayer.style.opacity = stroke.alpha ? String(stroke.alpha) : '';
    clearInkLayer();
    setPageTransform(ctxInk, page);
    inkSave();
    ctxInk.beginPath();
    ctxInk.rect(0, 0, PAGE_W, PAGE_H);
    ctxInk.clip();
    ctxInk.fillStyle = inkFill(ctxInk, stroke, inkColor(stroke.color));
    drawOverlay(); // show the first dot immediately
  } else if (tool === 'eraser') {
    // Erasing starts once the pen moves (or on a tap), so press-and-hold can open the wheel.
    st.action = { ...base, type: 'erase', last: w, tx: beginTx() };
    st.cursor = p;
    scheduleOverlay();
  } else if (tool === 'lasso') {
    if (grabSelection(base, w)) return;
    clearSelection();
    st.action = { ...base, type: 'lasso', page, pts: [lx, ly] };
  } else if (tool === 'text') {
    clearSelection();
    st.action = { ...base, type: 'text', page, x: lx, y: ly };
  } else if (tool === 'tape') {
    clearSelection();
    st.action = { ...base, type: 'tape', page, x0: lx, y0: ly, x1: lx, y1: ly };
  }
}

const ROTATE_GAP = 30; // screen px between the box and the rotate handle

/** Rotate handle position (page units): above the middle of the box, turning with it. */
function rotateHandlePos(sel) {
  const r = selRect(sel), z = st.cam.z;
  const cx = (r[0] + r[2]) / 2, cy = (r[1] + r[3]) / 2;
  const dist = (r[3] - r[1]) / 2 + 6 / z + ROTATE_GAP / z;
  const a = (sel.tf.rot || 0) - Math.PI / 2;
  return [cx + Math.cos(a) * dist, cy + Math.sin(a) * dist];
}

/** If the pen landed on the current selection, start moving it (or resizing from its corner). */
function grabSelection(base, w) {
  const sel = st.selection;
  if (!sel || pageIndexById(sel.pageId) < 0) return false;
  const si = pageIndexById(sel.pageId), r = selRect(sel), z = st.cam.z, pad = 6 / z;
  const sx = w.x, sy = w.y - pageTop(si);
  // Rotate handle above the box.
  const [hx, hy] = rotateHandlePos(sel);
  if (Math.hypot(sx - hx, sy - hy) < 22 / z) {
    const tf = sel.tf;
    tf.cx = (r[0] + r[2]) / 2;
    tf.cy = (r[1] + r[3]) / 2;
    st.action = { ...base, type: 'rotate', page: si, a0: Math.atan2(sy - tf.cy, sx - tf.cx) };
    selMenu.hidden = true;
    return true;
  }
  if (Math.hypot(sx - (r[2] + pad), sy - (r[3] + pad)) < 22 / z) {
    const tf = sel.tf;
    st.action = { ...base, type: 'scale', page: si, d0: Math.max(1, Math.hypot(r[2] + pad - tf.ox, r[3] + pad - tf.oy)) };
    selMenu.hidden = true;
    return true;
  }
  if (sx >= r[0] - 14 / z && sx <= r[2] + 14 / z && sy >= r[1] - 14 / z && sy <= r[3] + 14 / z) {
    st.action = { ...base, type: 'move', start: w };
    selMenu.hidden = true;
    return true;
  }
  return false;
}

function isTap(a) {
  return !a.moved && performance.now() - a.t0 < 350;
}

function finishAction() {
  const a = st.action;
  if (!a) return;
  st.action = null;
  clearTimeout(a.wheelTimer);
  stage.classList.remove('drawing');

  if (a.type === 'ink') {
    clearTimeout(a.holdTimer);
    inkRestore();
    const page = st.pages[a.page];
    const pts = a.stroke.pts;
    let consumed = false;
    // A quick pen tap on hidden tape reveals it instead of leaving a dot.
    if (isTap(a) && !a.snapped && pts.length) {
      consumed = toggleTapeAt(a.page, pts[0], pts[1], true);
    }
    // Scratch over writing to delete it.
    if (!consumed && !a.snapped && a.stroke.tool === 'pen' && settings.scribbleErase && isScribble(pts)) {
      consumed = scratchOut(a.page, a.stroke);
    }
    if (!consumed && page && pts.length) {
      const wasEmpty = page.strokes.length === 0 && page.items.length === 0;
      const oldKey = pictureKey(page, isDark());
      const tx = beginTx();
      touch(tx, page);
      page.strokes.push(a.stroke);
      commitTx(tx);
      if (a.stroke.tool === 'hl' || st.play) {
        render();
      } else {
        setPageTransform(ctxMain, a.page);
        drawInkStroke(ctxMain, a.stroke);
        addStrokeToPicture(page, a.stroke, oldKey);
      }
      // Keep a blank page at the end so you can keep writing.
      if (wasEmpty && a.page === st.pages.length - 1) addPageAt(st.pages.length);
    }
    clearInkLayer();
    liveLayer.classList.remove('hl');
    liveLayer.style.opacity = '';
    drawOverlay();
  } else if (a.type === 'hand') {
    if (isTap(a)) {
      const w = toWorld({ x: a.downX, y: a.downY }), pi = pageIndexAt(w.y);
      handTap(pi, w.x, w.y - pageTop(pi));
    } else if (performance.now() - a.lastT < 60 && Math.hypot(a.vx, a.vy) > 0.2) {
      startMomentum(a.vx, a.vy);
    } else {
      requestRender(); // scroll finished: redraw sharp
    }
  } else if (a.type === 'erase') {
    if (!a.moved) eraseAlong(a.last, a.last, a); // a tap erases what's under the pen
    commitTx(a.tx);
    if (a.pointerType !== 'mouse') st.cursor = null;
    scheduleOverlay();
  } else if (a.type === 'lasso') {
    selectInLasso(a);
    scheduleOverlay();
  } else if (['move', 'scale', 'rotate'].includes(a.type)) {
    applySelectionTransform();
    render();
  } else if (a.type === 'text') {
    if (!a.moved) {
      const page = st.pages[a.page];
      const hit = itemAt(page, a.x, a.y, 'text', 4);
      beginTextEdit(a.page, hit, a.x, a.y);
    }
  } else if (a.type === 'tape') {
    const w = Math.abs(a.x1 - a.x0), h = Math.abs(a.y1 - a.y0);
    if (w < 8 || h < 6) {
      toggleTapeAt(a.page, a.x0, a.y0, false);
    } else {
      const page = st.pages[a.page];
      const tx = beginTx();
      touch(tx, page);
      page.items.push({
        id: uid(), type: 'tape', x: Math.min(a.x0, a.x1), y: Math.min(a.y0, a.y1), w, h,
        color: settings.tools.tape.color, hidden: true,
      });
      commitTx(tx);
      render();
    }
    scheduleOverlay();
  }
}

function cancelAction() {
  const a = st.action;
  if (!a) return;
  clearTimeout(a.wheelTimer);
  stage.classList.remove('drawing');
  if (a.type === 'erase' && !a.moved) {
    st.action = null; // nothing erased yet
    scheduleOverlay();
    return;
  }
  if (a.type === 'ink') {
    clearTimeout(a.holdTimer);
    st.action = null;
    inkRestore();
    clearInkLayer();
    liveLayer.classList.remove('hl');
    liveLayer.style.opacity = '';
    drawOverlay();
  } else if (a.type === 'lasso' || a.type === 'text' || a.type === 'tape' || a.type === 'hand') {
    st.action = null;
    scheduleOverlay();
  } else {
    finishAction();
  }
}

function snapNow(a) {
  if (!a || st.action !== a || a.type !== 'ink' || a.snapped) return;
  const shape = snapShape(a.stroke.pts);
  if (!shape) return;
  a.shape = shape;
  a.shapeFrom = { x: a.live.tipX, y: a.live.tipY };
  a.stroke.pts = shapeToFlat(shape);
  a.stroke.np = 1;
  a.snapped = true;
  drawSnapped(a);
  drawOverlay();
}

function drawSnapped(a) {
  clearInkLayer();
  setPageTransform(ctxInk, a.page);
  ctxInk.fillStyle = inkFill(ctxInk, a.stroke, inkColor(a.stroke.color));
  ctxInk.fill(getGeom(a.stroke).path);
}

/**
 * "Scratch out": a scribble drawn over writing deletes the strokes (and typed
 * text) it covers. Returns false if it covered nothing, so it stays as ink.
 */
function scratchOut(pi, scribble) {
  const page = st.pages[pi];
  const g = getGeom(scribble), sb = g.bbox, ss = g.samples;
  const pad = 4;
  const inBox = (x, y) => x >= sb[0] - pad && x <= sb[2] + pad && y >= sb[1] - pad && y <= sb[3] + pad;
  const hits = new Set();
  for (const o of page.strokes) {
    const og = getGeom(o), b = og.bbox;
    if (b[2] < sb[0] || b[0] > sb[2] || b[3] < sb[1] || b[1] > sb[3]) continue;
    const os = og.samples, count = os.length / 3, step = Math.max(1, Math.floor(count / 30));
    let inside = 0, total = 0;
    for (let k = 0; k < count; k += step) {
      total++;
      if (inBox(os[k * 3], os[k * 3 + 1])) inside++;
    }
    if (!total || inside / total < 0.6) continue;
    // ...and the scribble actually passes over it.
    let crossed = false;
    const sStep = Math.max(1, Math.floor(ss.length / 3 / 60));
    for (let k = 0; k < ss.length && !crossed; k += 3 * sStep) crossed = strokeHit(o, ss[k], ss[k + 1], ss[k + 2] + 2);
    if (crossed) hits.add(o.id);
  }
  for (const it of page.items) {
    if (it.type !== 'text') continue;
    const b = itemBBox(it);
    if (inBox((b[0] + b[2]) / 2, (b[1] + b[3]) / 2) && b[2] - b[0] < (sb[2] - sb[0]) * 1.3) hits.add(it.id);
  }
  if (!hits.size) return false;
  const tx = beginTx();
  touch(tx, page);
  page.strokes = page.strokes.filter((s) => !hits.has(s.id));
  page.items = page.items.filter((it) => !hits.has(it.id));
  commitTx(tx);
  render();
  toast('Scratched out · two-finger tap to undo');
  return true;
}

/** Reveals/hides tape at a point. onlyHidden: pen taps only reveal. Returns true if a tape was hit. */
function toggleTapeAt(pi, x, y, onlyHidden) {
  const page = st.pages[pi];
  const it = itemAt(page, x, y, 'tape');
  if (!it || (onlyHidden && !it.hidden)) return false;
  page.items = page.items.map((o) => (o === it ? { ...it, hidden: !it.hidden } : o));
  markDirty(page);
  render();
  return true;
}

// ---- eraser

function eraseAlong(from, to, a) {
  const r = settings.tools.eraser.size / st.cam.z;
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  const n = Math.max(1, Math.ceil(d / (r * 0.5)));
  for (let k = 0; k <= n; k++) {
    const x = from.x + ((to.x - from.x) * k) / n;
    const y = from.y + ((to.y - from.y) * k) / n;
    const i = pageIndexAt(y);
    eraseAt(i, x, y - pageTop(i), r, a);
  }
}

function strokeHit(s, x, y, r) {
  const g = getGeom(s), b = g.bbox;
  if (x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r) return false;
  const sm = g.samples;
  for (let k = 0; k < sm.length; k += 3) {
    const dx = sm[k] - x, dy = sm[k + 1] - y, rr = sm[k + 2] + r;
    if (dx * dx + dy * dy <= rr * rr) return true;
  }
  return false;
}

/** Splits a stroke where the eraser touches it ("precise" eraser). */
function splitStroke(s, x, y, r) {
  const src = s.pts, step = Math.max(0.5, r / 3);
  const P = [];
  for (let k = 0; k + 2 < src.length; k += 3) {
    if (k) {
      const px = src[k - 3], py = src[k - 2], pp = src[k - 1];
      const d = Math.hypot(src[k] - px, src[k + 1] - py), n = Math.floor(d / step);
      for (let j = 1; j < n; j++) {
        const t = j / n;
        P.push(px + (src[k] - px) * t, py + (src[k + 1] - py) * t, pp + (src[k + 2] - pp) * t);
      }
    }
    P.push(src[k], src[k + 1], src[k + 2]);
  }
  const rr = r + s.size * 0.6;
  const runs = [];
  let cur = [];
  for (let k = 0; k < P.length; k += 3) {
    if (Math.hypot(P[k] - x, P[k + 1] - y) <= rr) {
      if (cur.length) runs.push(cur);
      cur = [];
    } else {
      cur.push(Math.round(P[k] * 100) / 100, Math.round(P[k + 1] * 100) / 100, P[k + 2]);
    }
  }
  if (cur.length) runs.push(cur);
  return runs.filter((run) => run.length >= 6).map((pts) => ({ ...s, id: uid(), pts }));
}

function eraseAt(pi, x, y, r, a) {
  const page = st.pages[pi];
  const precise = settings.eraserMode === 'precise';
  let changed = false;
  for (let i = page.strokes.length - 1; i >= 0; i--) {
    const s = page.strokes[i];
    if (!strokeHit(s, x, y, r)) continue;
    touch(a.tx, page);
    if (precise) page.strokes.splice(i, 1, ...splitStroke(s, x, y, r));
    else page.strokes.splice(i, 1);
    changed = true;
  }
  if (changed) {
    markDirty(page);
    requestRender();
  }
}

// ---------------------------------------------------------------------------
// Selection: lasso, move, resize, cut/copy/paste, duplicate, colour, flashcard

function pointInPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i], yi = poly[i + 1], xj = poly[j], yj = poly[j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function bboxOf(page, ids) {
  const bb = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (b) => {
    bb[0] = Math.min(bb[0], b[0]);
    bb[1] = Math.min(bb[1], b[1]);
    bb[2] = Math.max(bb[2], b[2]);
    bb[3] = Math.max(bb[3], b[3]);
  };
  for (const s of page.strokes) if (ids.has(s.id)) add(getGeom(s).bbox);
  for (const it of page.items) if (ids.has(it.id)) add(itemBBox(it));
  return bb;
}

/** mode 'lasso': full action menu; 'hand': straight to colours + delete. */
function select(page, ids, mode = 'lasso') {
  if (!ids.size) return clearSelection();
  const bbox = bboxOf(page, ids);
  st.selection = { pageId: page.id, ids, bbox, tf: freshTf(bbox), mode, view: mode === 'hand' ? 'colors' : 'actions' };
  if (mode === 'trace') pasteMenu.hidden = true;
  buildSelMenu();
  positionSelMenu();
  scheduleOverlay();
}

/** The top-most thing under a point: tape, text, ink, highlighter, then pictures. */
function hitObject(page, x, y) {
  const r = 10 / st.cam.z;
  const tape = itemAt(page, x, y, 'tape', 2);
  if (tape) return tape;
  const text = itemAt(page, x, y, 'text', 2);
  if (text) return text;
  for (const hl of [false, true]) {
    for (let i = page.strokes.length - 1; i >= 0; i--) {
      const s = page.strokes[i];
      if ((s.tool === 'hl') === hl && strokeHit(s, x, y, r)) return s;
    }
  }
  return itemAt(page, x, y, 'image', 2);
}

/** Hand tool tap: reveal/hide tape, jump the recording, or pick something to recolour. */
function handTap(pi, x, y) {
  if (toggleTapeAt(pi, x, y, false)) return;
  if (st.play && api.trySeekAt?.(pi, x, y)) return;
  const page = st.pages[pi];
  const obj = hitObject(page, x, y);
  if (!obj) return clearSelection();
  select(page, new Set([obj.id]), 'hand');
}

function selectInLasso(a) {
  const page = st.pages[a.page];
  const poly = a.pts;
  const ids = new Set();
  if (poly.length < 8 || !a.moved) {
    // A tap: pick the thing under the pen; on empty space offer Paste.
    const x = poly[0], y = poly[1];
    const obj = hitObject(page, x, y);
    if (obj) ids.add(obj.id);
    if (!ids.size) showPasteMenu(a.page, x, y);
    return select(page, ids);
  }
  let lx0 = Infinity, ly0 = Infinity, lx1 = -Infinity, ly1 = -Infinity;
  for (let i = 0; i < poly.length; i += 2) {
    lx0 = Math.min(lx0, poly[i]);
    lx1 = Math.max(lx1, poly[i]);
    ly0 = Math.min(ly0, poly[i + 1]);
    ly1 = Math.max(ly1, poly[i + 1]);
  }
  for (const s of page.strokes) {
    const g = getGeom(s), b = g.bbox;
    if (b[2] < lx0 || b[0] > lx1 || b[3] < ly0 || b[1] > ly1) continue;
    const sm = g.samples, count = sm.length / 3;
    const step = Math.max(1, Math.floor(count / 24));
    let inside = 0, total = 0;
    for (let k = 0; k < count; k += step) {
      total++;
      if (pointInPoly(sm[k * 3], sm[k * 3 + 1], poly)) inside++;
    }
    if (total && inside / total >= 0.5) ids.add(s.id);
  }
  for (const it of page.items) {
    if (it.trace) continue; // the tracing photo stays put under the page
    const b = itemBBox(it);
    if (pointInPoly((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, poly)) ids.add(it.id);
  }
  select(page, ids);
  // A flashcard waiting for its answer takes this lasso selection.
  if (ids.size) api.onLassoSelected?.();
}

function clearSelection() {
  if (!st.selection) return;
  st.selection = null;
  selMenu.hidden = true;
  scheduleOverlay();
  requestRender();
}

function getSelectionObjects() {
  const sel = st.selection;
  if (!sel) return null;
  const page = pageById(sel.pageId);
  return {
    page,
    strokes: page.strokes.filter((s) => sel.ids.has(s.id)),
    items: page.items.filter((it) => sel.ids.has(it.id)),
    bbox: sel.bbox,
  };
}

function transformStroke(s, T, k) {
  const p = s.pts, out = new Array(p.length);
  for (let i = 0; i + 2 < p.length; i += 3) {
    const [x, y] = T(p[i], p[i + 1]);
    out[i] = Math.round(x * 100) / 100;
    out[i + 1] = Math.round(y * 100) / 100;
    out[i + 2] = p[i + 2];
  }
  return { ...s, pts: out, size: Math.round(s.size * k * 100) / 100 };
}

/** Moves/scales/rotates an item by its centre so rotated items keep their shape. dRot in radians. */
function transformItem(it, T, k, dRot = 0) {
  const [cx, cy] = itemCenter(it);
  const [nx, ny] = T(cx, cy);
  const r = itemRect(it);
  const w = (r[2] - r[0]) * k, h = (r[3] - r[1]) * k;
  let rot = (it.rot || 0) + dRot;
  rot = Math.atan2(Math.sin(rot), Math.cos(rot));
  if (Math.abs(rot) < 1e-4) rot = 0;
  const x = nx - w / 2, y = ny - h / 2;
  if (it.type === 'text') return { ...it, x, y, w: it.w * k, size: it.size * k, rot };
  return { ...it, x, y, w: it.w * k, h: it.h * k, rot };
}

function applySelectionTransform() {
  const sel = st.selection;
  if (!sel) return;
  const { dx, dy, s } = sel.tf;
  const rot = sel.tf.rot || 0;
  if (!dx && !dy && s === 1 && !rot) return;
  const page = pageById(sel.pageId);
  const src = pageIndexById(page.id);
  // If the selection was dropped onto another page, it moves to that page.
  const r = selRect(sel);
  const dst = pageIndexAt(pageTop(src) + (r[1] + r[3]) / 2);
  const shift = pageTop(src) - pageTop(dst);
  const map = tfMap(sel.tf);
  const T = (x, y) => {
    const [X, Y] = map(x, y);
    return [X, Y + shift];
  };
  const tx = beginTx();
  touch(tx, page);
  if (dst === src) {
    page.strokes = page.strokes.map((o) => (sel.ids.has(o.id) ? transformStroke(o, T, s) : o));
    page.items = page.items.map((o) => (sel.ids.has(o.id) ? transformItem(o, T, s, rot) : o));
  } else {
    const to = st.pages[dst];
    touch(tx, to);
    to.strokes = [...to.strokes, ...page.strokes.filter((o) => sel.ids.has(o.id)).map((o) => transformStroke(o, T, s))];
    to.items = [...to.items, ...page.items.filter((o) => sel.ids.has(o.id)).map((o) => transformItem(o, T, s, rot))];
    page.strokes = page.strokes.filter((o) => !sel.ids.has(o.id));
    page.items = page.items.filter((o) => !sel.ids.has(o.id));
    sel.pageId = to.id;
    toast(`Moved to page ${dst + 1}`);
  }
  commitTx(tx);
  sel.bbox = bboxOf(pageById(sel.pageId), sel.ids);
  sel.tf = freshTf(sel.bbox);
}

function freshTf(b) {
  return { ox: b[0], oy: b[1], dx: 0, dy: 0, s: 1, rot: 0, cx: (b[0] + b[2]) / 2, cy: (b[1] + b[3]) / 2 };
}

/** Point mapping for the selection's pending move / scale / rotation. */
function tfMap(tf) {
  const { ox, oy, dx, dy, s } = tf;
  const rot = tf.rot || 0, c = Math.cos(rot), sn = Math.sin(rot);
  return (x, y) => {
    let X = ox + (x - ox) * s + dx, Y = oy + (y - oy) * s + dy;
    if (rot) {
      const ux = X - tf.cx, uy = Y - tf.cy;
      X = tf.cx + ux * c - uy * sn;
      Y = tf.cy + ux * sn + uy * c;
    }
    return [X, Y];
  };
}

function cloneObjects(strokes, items, dx, dy) {
  const T = (x, y) => [x + dx, y + dy];
  return {
    strokes: strokes.map((s) => ({ ...transformStroke(s, T, 1), id: uid() })),
    items: items.map((it) => ({ ...transformItem(it, T, 1), id: uid() })),
  };
}

function addObjects(pi, strokes, items) {
  const page = st.pages[pi];
  const tx = beginTx();
  touch(tx, page);
  page.strokes = [...page.strokes, ...strokes];
  page.items = [...page.items, ...items];
  commitTx(tx);
  if (settings.tool !== 'lasso') setTool('lasso');
  select(page, new Set([...strokes, ...items].map((o) => o.id)));
  render();
}

function paste(pi, x, y) {
  if (!clipboard) return;
  const b = clipboard.bbox;
  const w = b[2] - b[0], h = b[3] - b[1];
  const nx = clamp(x, 0, Math.max(0, PAGE_W - w)), ny = clamp(y, 0, Math.max(0, PAGE_H - h));
  const c = cloneObjects(clipboard.strokes, clipboard.items, nx - b[0], ny - b[1]);
  addObjects(pi, c.strokes, c.items);
}

/** Lasso tap on empty space: "Select all" on this page, and "Paste" if something was copied. */
function showPasteMenu(pi, x, y) {
  const page = st.pages[pi];
  pasteMenu.replaceChildren();
  const items = page.items.filter((it) => !it.trace);
  if (page.strokes.length || items.length) {
    const all = el('button', '', 'Select all');
    all.type = 'button';
    all.addEventListener('click', () => {
      pasteMenu.hidden = true;
      select(page, new Set([...page.strokes, ...items].map((o) => o.id)));
    });
    pasteMenu.append(all);
  }
  if (clipboard) {
    const b = el('button', '', 'Paste');
    b.type = 'button';
    b.addEventListener('click', () => {
      pasteMenu.hidden = true;
      paste(pi, x, y);
    });
    pasteMenu.append(b);
  }
  if (!pasteMenu.children.length) return;
  const p = toScreen(pi, x, y);
  pasteMenu.hidden = false;
  pasteMenu.style.transform = `translate(${clamp(p.x - pasteMenu.offsetWidth / 2, 8, st.w - pasteMenu.offsetWidth - 8)}px, ${clamp(p.y - 52, 8, st.h - 48)}px)`;
}

async function selectionAction(act) {
  const o = getSelectionObjects();
  if (!o) return;
  const { page } = o;
  const sel = st.selection;
  if (act === 'copy' || act === 'cut') {
    clipboard = { strokes: o.strokes, items: o.items, bbox: [...o.bbox] };
    toast(act === 'copy' ? 'Copied' : 'Cut');
  }
  if (act === 'done') return clearSelection();
  if (act === 'delete' || act === 'cut') {
    const tx = beginTx();
    touch(tx, page);
    page.strokes = page.strokes.filter((s) => !sel.ids.has(s.id));
    page.items = page.items.filter((it) => !sel.ids.has(it.id));
    commitTx(tx);
    clearSelection();
    render();
  } else if (act === 'duplicate') {
    const c = cloneObjects(o.strokes, o.items, 24, 24);
    addObjects(pageIndexById(page.id), c.strokes, c.items);
  } else if (act === 'color') {
    sel.view = 'colors';
    buildSelMenu();
    positionSelMenu();
  } else if (act === 'back' || act === 'more') {
    sel.view = 'actions';
    if (act === 'more') sel.expanded = true;
    buildSelMenu();
    positionSelMenu();
  } else if (act === 'card') {
    api.startCard?.();
  }
}

/** Which colours fit the selection: highlighter, tape, or ink/text. Null for pictures only. */
function paletteFor(o) {
  const tapes = o.items.filter((it) => it.type === 'tape');
  const texts = o.items.filter((it) => it.type === 'text');
  const pens = o.strokes.filter((s) => s.tool === 'pen');
  const hls = o.strokes.filter((s) => s.tool === 'hl');
  if (pens.length || texts.length) return { kind: 'pen', colors: PEN_COLORS };
  if (hls.length) return { kind: 'hl', colors: HL_COLORS };
  if (tapes.length) return { kind: 'tape', colors: TAPE_COLORS };
  return null;
}

function recolorSelection(kind, color) {
  const sel = st.selection;
  if (!sel) return;
  const page = pageById(sel.pageId);
  const tx = beginTx();
  touch(tx, page);
  page.strokes = page.strokes.map((s) => {
    if (!sel.ids.has(s.id)) return s;
    if ((kind === 'pen' && s.tool === 'pen') || (kind === 'hl' && s.tool === 'hl')) return { ...s, color };
    return s;
  });
  page.items = page.items.map((it) => {
    if (!sel.ids.has(it.id)) return it;
    if ((kind === 'pen' && it.type === 'text') || (kind === 'tape' && it.type === 'tape')) return { ...it, color };
    return it;
  });
  commitTx(tx);
  render();
  buildSelMenu();
}

function pmButton(label, act, cls = '') {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', () => selectionAction(act));
  return b;
}

const TRASH_SVG = '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V4.8h4V7M7 7l.8 12.2h8.4L17 7"/></svg>';

/** Fills the floating menu above the selection (actions, or a colour row). */
function buildSelMenu() {
  const sel = st.selection;
  selMenu.replaceChildren();
  if (!sel) return;
  if (sel.mode === 'trace') {
    // Placing the tracing photo.
    selMenu.append(el('span', 'pm-label', 'Drag, resize or rotate the photo'), el('span', 'pm-sep'), pmButton('Remove', 'delete', 'danger'), pmButton('Done', 'done', 'accent'));
    return;
  }
  const o = getSelectionObjects();
  const pal = paletteFor(o);
  if (sel.view === 'colors') {
    if (sel.mode === 'lasso' || sel.expanded) {
      const back = pmButton('', 'back', 'pm-icon');
      back.setAttribute('aria-label', 'Back');
      back.innerHTML = '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>';
      selMenu.append(back);
    }
    if (pal) {
      const used = new Set([...o.strokes.map((s) => s.color), ...o.items.map((it) => it.color)]);
      for (const c of pal.colors) {
        const b = el('button', 'pm-swatch' + (used.size === 1 && used.has(c) ? ' on' : ''));
        b.type = 'button';
        b.style.setProperty('--c', inkColor(c));
        b.setAttribute('aria-label', `Colour ${c}`);
        b.addEventListener('click', () => recolorSelection(pal.kind, c));
        selMenu.append(b);
      }
      if (pal.kind !== 'tape') {
        const more = el('button', 'pm-swatch more');
        more.type = 'button';
        more.setAttribute('aria-label', 'More colours');
        more.addEventListener('click', () => {
          if (isOpenFor(more)) return closePopover();
          colorPanel(more, pal.kind === 'hl' ? 'hl' : 'pen', (c) => recolorSelection(pal.kind, c));
        });
        selMenu.append(more);
      }
    }
    if (sel.mode === 'hand' && !sel.expanded) {
      if (pal) selMenu.append(el('span', 'pm-sep'));
      const del = pmButton('', 'delete', 'pm-icon danger');
      del.setAttribute('aria-label', 'Delete');
      del.innerHTML = TRASH_SVG;
      const more = pmButton('', 'more', 'pm-icon');
      more.setAttribute('aria-label', 'More: cut, copy, duplicate, flashcard');
      more.innerHTML = '<svg viewBox="0 0 24 24" style="fill:currentColor;stroke:none"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';
      selMenu.append(del, more);
    }
    return;
  }
  selMenu.append(
    pmButton('Cut', 'cut'),
    pmButton('Copy', 'copy'),
    pmButton('Duplicate', 'duplicate'),
    pmButton('Delete', 'delete', 'danger'),
  );
  if (pal) {
    selMenu.append(el('span', 'pm-sep'));
    const c = pmButton('Colour', 'color');
    c.prepend(el('span', 'dot'));
    selMenu.append(c);
  }
  if (!st.cardDraft) selMenu.append(pmButton('Flashcard', 'card', 'accent'));
}

function positionSelMenu() {
  const sel = st.selection;
  if (!sel || (st.action && ['move', 'scale', 'rotate'].includes(st.action.type))) {
    selMenu.hidden = true;
    return;
  }
  const i = pageIndexById(sel.pageId);
  if (i < 0) return;
  const r = selRect(sel);
  const a = toScreen(i, r[0], r[1]), b = toScreen(i, r[2], r[3]);
  selMenu.hidden = false;
  const mw = selMenu.offsetWidth, mh = selMenu.offsetHeight;
  // Sit above the rotate handle; if there's no room, go below the box.
  let y = a.y - mh - 16 - ROTATE_GAP - 14;
  if (y < 8) y = b.y + 26;
  y = clamp(y, 8, st.h - mh - 8);
  const x = clamp((a.x + b.x) / 2 - mw / 2, 8, Math.max(8, st.w - mw - 8));
  selMenu.style.transform = `translate(${x}px, ${y}px)`;
}

// ---------------------------------------------------------------------------
// Typed text

function beginTextEdit(pi, item, x, y) {
  const page = st.pages[pi];
  const t = settings.tools.text;
  const it = item || {
    id: uid(), type: 'text', x, y: Math.max(0, y - (t.size * LINE_HEIGHT) / 2),
    w: clamp(PAGE_W - x - 36, 120, 460), text: '', size: t.size, color: t.color,
  };
  st.editing = { pageId: page.id, item: it, isNew: !item };
  textEd.value = it.text;
  textEd.hidden = false;
  positionTextEditor();
  textEd.focus();
  if (item) textEd.setSelectionRange(textEd.value.length, textEd.value.length);
  render();
}

function positionTextEditor() {
  if (!st.editing) {
    textEd.hidden = true;
    $('text-handle').hidden = true;
    return;
  }
  const { item } = st.editing;
  const i = pageIndexById(st.editing.pageId);
  const p = toScreen(i, item.x, item.y), z = st.cam.z;
  const s = textEd.style;
  s.transform = `translate(${p.x}px, ${p.y}px)`;
  s.width = `${item.w * z}px`;
  s.font = `${item.size * z}px/${LINE_HEIGHT} ${FONT}`;
  s.color = inkColor(item.color);
  s.height = 'auto';
  const h = Math.max(textEd.scrollHeight, item.size * z * LINE_HEIGHT);
  s.height = `${h}px`;
  // Rotated text stays rotated while you type.
  s.transformOrigin = `${(item.w * z) / 2}px ${h / 2}px`;
  if (item.rot) s.transform += ` rotate(${item.rot}rad)`;
  // Width handle on the right edge of the box (not for rotated text).
  const th = $('text-handle');
  th.hidden = !!item.rot;
  th.style.transform = `translate(${p.x + item.w * z + 6}px, ${p.y + h / 2}px)`;
}

/** Drag the handle on the text box's right edge to make it wider or narrower. */
function startTextResize(e) {
  if (!st.editing) return;
  e.preventDefault(); // keep the keyboard open
  e.stopPropagation();
  const th = e.currentTarget;
  st.resizingText = true;
  try {
    th.setPointerCapture(e.pointerId);
  } catch {
    /* ignore */
  }
  const move = (ev) => {
    if (!st.editing) return;
    const it = st.editing.item;
    const i = pageIndexById(st.editing.pageId);
    const left = toScreen(i, it.x, it.y).x;
    const w = clamp((ev.clientX - st.left - left) / st.cam.z, 60, PAGE_W - it.x);
    st.editing.item = { ...it, w };
    positionTextEditor();
  };
  const up = () => {
    st.resizingText = false;
    th.removeEventListener('pointermove', move);
    th.removeEventListener('pointerup', up);
    th.removeEventListener('pointercancel', up);
    if (st.editing) textEd.focus();
  };
  th.addEventListener('pointermove', move);
  th.addEventListener('pointerup', up);
  th.addEventListener('pointercancel', up);
}

function endTextEdit() {
  const ed = st.editing;
  if (!ed) return;
  st.editing = null;
  textEd.hidden = true;
  $('text-handle').hidden = true;
  textEd.blur();
  const page = pageById(ed.pageId);
  if (!page) return;
  const text = textEd.value.replace(/\s+$/, '');
  const tx = beginTx();
  touch(tx, page);
  if (!text) {
    if (!ed.isNew) page.items = page.items.filter((it) => it.id !== ed.item.id);
  } else {
    const ni = { ...ed.item, text };
    if (ed.isNew) page.items = [...page.items, ni];
    else page.items = page.items.map((it) => (it.id === ni.id ? ni : it));
  }
  commitTx(tx);
  render();
}

function updateEditingStyle(patch) {
  if (!st.editing) return;
  st.editing.item = { ...st.editing.item, ...patch };
  positionTextEditor();
}

// ---------------------------------------------------------------------------
// Pictures

// ---- Pictures and tracing photos

let imageMode = 'insert'; // what the next picked file is for: 'insert' or 'trace'

const traceOf = (page) => page.items.find((it) => it.trace);

/** Image button: insert a picture, or put a photo under the page to trace over. */
function openImagePanel() {
  const anchor = $('tool-image');
  if (isOpenFor(anchor)) return closePopover();
  const pi = currentPageIndex(), page = st.pages[pi];
  const trace = traceOf(page);
  const box = el('div', 'pop image-pop');
  const pick = (mode) => {
    imageMode = mode;
    closePopover();
    imageInput.click();
  };
  const item = (label, sub, icon, onClick) => {
    const b = el('button', 'pop-item tall');
    b.type = 'button';
    b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg><span><span></span><small></small></span>`;
    b.querySelector('span span').textContent = label;
    b.querySelector('small').textContent = sub;
    b.addEventListener('click', onClick);
    return b;
  };
  const list = el('div', 'pop-items');
  list.append(
    item('Insert picture', 'Add a photo to your notes', '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m21 16-5-5-8 8"/>', () => pick('insert')),
    item(trace ? 'Change tracing photo' : 'Trace a photo', 'Put a photo under the page and draw over it', '<rect x="6" y="3" width="13" height="17" rx="1.5"/><path d="M3 7v12.5A1.5 1.5 0 0 0 4.5 21H15"/><path d="m9 15 2.5-3 2 2 1.5-2 2 3"/>', () => pick('trace')),
  );
  box.append(list);

  if (trace) {
    // Changes are collected into one undo step, saved when the panel closes.
    const tx = beginTx();
    touch(tx, page);
    const update = (patch) => {
      page.items = page.items.map((it) => (it.id === trace.id ? { ...it, ...patch } : it));
      render();
    };
    const cur = () => traceOf(page) || trace;
    const sec = el('div', 'pop-section');
    sec.append(el('div', 'pop-section-title', 'Tracing photo'));
    sec.append(sliderRow('Photo strength', 10, 90, 1, Math.round((trace.fade ?? TRACE_FADE) * 100), (v) => `${Math.round(v)}%`, (v) => update({ fade: Math.round(v) / 100 })));
    sec.append(toggleRow('Show photo', 'Hide it to check your drawing on its own', !trace.traceHidden, (v) => update({ traceHidden: !v })));
    const row = el('div', 'pop-buttons');
    const adjust = el('button', 'btn ghost small', 'Move / resize');
    adjust.type = 'button';
    adjust.addEventListener('click', () => {
      if (cur().traceHidden) update({ traceHidden: false });
      closePopover(); // saves the changes
      select(page, new Set([trace.id]), 'trace');
      render();
    });
    const remove = el('button', 'btn small danger', 'Remove');
    remove.type = 'button';
    remove.addEventListener('click', () => {
      page.items = page.items.filter((it) => it.id !== trace.id);
      closePopover();
      render();
    });
    row.append(adjust, remove);
    sec.append(row);
    box.append(sec);
    openPopover(anchor, box, { onClose: () => commitTx(tx) });
    return;
  }
  openPopover(anchor, box);
}

async function onImagePicked(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file || !st.open) return;
  const mode = imageMode;
  imageMode = 'insert';
  try {
    const { blob, w, h } = await prepareImage(file, mode === 'trace' ? 2000 : 1600);
    const id = uid();
    await db.putBlob(id, blob);
    const pi = currentPageIndex();
    if (mode === 'trace') return addTracePhoto(pi, id, w, h);
    const k = Math.min(1, (PAGE_W * 0.6) / w, (PAGE_H * 0.45) / h);
    const iw = w * k, ih = h * k;
    const cy = st.cam.y + st.h / 2 / st.cam.z - pageTop(pi);
    const item = {
      id: uid(), type: 'image', blob: id, w: iw, h: ih,
      x: (PAGE_W - iw) / 2, y: clamp(cy - ih / 2, 20, PAGE_H - ih - 20),
    };
    addObjects(pi, [], [item]);
    toast('Drag to move · corner handle to resize');
  } catch (err) {
    console.error(err);
    toast("That picture couldn't be added");
  }
}

/** Puts a photo under the page (fitted to it), replacing this page's old one. */
function addTracePhoto(pi, blobId, w, h) {
  const page = st.pages[pi], top = pageTop(pi);
  // Start in the middle of what you're looking at, small enough that every
  // handle is on screen; then drag, resize or rotate it into place.
  const vx0 = Math.max(0, st.cam.x), vx1 = Math.min(PAGE_W, st.cam.x + st.w / st.cam.z);
  const vy0 = Math.max(0, st.cam.y - top), vy1 = Math.min(PAGE_H, st.cam.y + st.h / st.cam.z - top);
  const bw = Math.max(120, vx1 - vx0), bh = Math.max(120, vy1 - vy0);
  const k = Math.min((bw * 0.75) / w, (bh * 0.7) / h);
  const iw = w * k, ih = h * k;
  const cx = clamp((vx0 + vx1) / 2, iw / 2, PAGE_W - iw / 2), cy = clamp((vy0 + vy1) / 2, ih / 2, PAGE_H - ih / 2);
  const item = {
    id: uid(), type: 'image', trace: true, fade: TRACE_FADE, blob: blobId, w: iw, h: ih,
    x: cx - iw / 2, y: cy - ih / 2,
  };
  const tx = beginTx();
  touch(tx, page);
  page.items = [item, ...page.items.filter((it) => !it.trace)];
  commitTx(tx);
  render();
  select(page, new Set([item.id]), 'trace');
  render();
}

// ---------------------------------------------------------------------------
// Finger gestures: one finger scrolls, two fingers pinch-zoom,
// two-finger tap = undo, three-finger tap = redo.

function gestureFrame() {
  const pts = [...st.touches.values()];
  let cx = 0, cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= pts.length || 1;
  cy /= pts.length || 1;
  const d = pts.length >= 2 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
  return { cx, cy, d, n: pts.length };
}

function beginGesture() {
  stopMomentum();
  const f = gestureFrame(), now = performance.now();
  const g = st.gesture || { t0: now, maxN: 0, moved: false, vx: 0, vy: 0, lastDown: now, spread: 0 };
  // How far apart in time the fingers landed (a real two-finger tap lands together).
  if (f.n > g.maxN && g.maxN > 0) g.spread = Math.max(g.spread, now - g.lastDown);
  if (f.n > g.maxN) g.lastDown = now;
  g.maxN = Math.max(g.maxN, f.n);
  g.cx0 = f.cx;
  g.cy0 = f.cy;
  g.d0 = f.d || 1;
  g.z0 = st.cam.z;
  g.anchor = toWorld({ x: f.cx, y: f.cy });
  g.lastCx = f.cx;
  g.lastCy = f.cy;
  g.lastT = now;
  st.gesture = g;
}

function moveGesture() {
  const g = st.gesture, f = gestureFrame();
  if (!f.n) return;
  if (Math.hypot(f.cx - g.cx0, f.cy - g.cy0) > 10 || (f.n >= 2 && Math.abs(f.d - g.d0) > 10)) g.moved = true;
  if (f.n >= 2) st.cam.z = clamp((g.z0 * f.d) / g.d0, zMin(), zMax());
  st.cam.x = g.anchor.x - f.cx / st.cam.z;
  st.cam.y = g.anchor.y - f.cy / st.cam.z;
  clampCam();
  const now = performance.now(), dt = now - g.lastT;
  if (dt > 0) {
    g.vx = g.vx * 0.4 + ((f.cx - g.lastCx) / dt) * 0.6;
    g.vy = g.vy * 0.4 + ((f.cy - g.lastCy) / dt) * 0.6;
  }
  g.lastCx = f.cx;
  g.lastCy = f.cy;
  g.lastT = now;
  requestRender();
}

function endGesture(cancelled, lastPoint) {
  const g = st.gesture;
  st.gesture = null;
  if (!g) return;
  const now = performance.now();
  if (!cancelled && !g.moved && now - g.t0 < 350) {
    // Ignore taps that are really a palm: right after writing, or a big contact.
    const palmy = st.palmSeen || penRecently(g.maxN >= 2 ? MULTI_TAP_QUIET_MS : ONE_TAP_QUIET_MS);
    st.palmSeen = false;
    if (palmy) return;
    if (g.maxN >= 2) {
      // Fingers must land together; a palm rolls on over time.
      if (!settings.tapGestures || g.spread > 150) return;
      if (g.maxN === 2) undo();
      else if (g.maxN === 3) redo();
      return;
    }
    if (g.maxN === 1 && lastPoint) fingerTap(lastPoint);
    return;
  }
  if (now - g.lastT < 60 && Math.hypot(g.vx, g.vy) > 0.2) startMomentum(g.vx, g.vy);
  else requestRender(); // gesture over: redraw sharp at the new zoom
}

/** One-finger tap: reveal/hide tape, jump the recording to that note, or deselect. */
function fingerTap(p) {
  const w = toWorld(p), pi = pageIndexAt(w.y), x = w.x, y = w.y - pageTop(pi);
  if (st.editing) endTextEdit();
  // Finger double-tap: jump back to the previous tool (stands in for Pencil double-tap).
  const now = performance.now(), last = st.lastTap;
  if (settings.fingerDoubleTap && last && now - last.t < 380 && Math.hypot(p.x - last.x, p.y - last.y) < 60) {
    st.lastTap = null;
    if (last.tape) toggleTapeAt(last.tape.pi, last.tape.x, last.tape.y, false); // undo the first tap's reveal
    swapToPrevious();
    return;
  }
  st.lastTap = { t: now, x: p.x, y: p.y };
  if (settings.tool === 'hand') return handTap(pi, x, y);
  if (toggleTapeAt(pi, x, y, false)) {
    st.lastTap.tape = { pi, x, y };
    return;
  }
  if (st.play && api.trySeekAt?.(pi, x, y)) return;
  clearSelection();
}

function startMomentum(vx, vy) {
  stopMomentum(); // never run two glides at once
  let last = performance.now();
  const step = (t) => {
    const dt = Math.min(32, t - last);
    last = t;
    st.cam.x -= (vx * dt) / st.cam.z;
    st.cam.y -= (vy * dt) / st.cam.z;
    const decay = Math.pow(0.95, dt / 16);
    vx *= decay;
    vy *= decay;
    clampCam();
    st.momentum = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(step) : 0;
    render(); // the last frame (momentum 0) is drawn sharp
  };
  st.momentum = requestAnimationFrame(step);
}

function stopMomentum() {
  if (st.momentum) cancelAnimationFrame(st.momentum);
  st.momentum = 0;
}

// ---------------------------------------------------------------------------
// Pages

function addPageAt(index) {
  const p = newPage();
  st.pages.splice(index, 0, p);
  markDirty(p);
  syncPageIds();
  requestRender();
  return p;
}

// ---------------------------------------------------------------------------
// Toolbar

function updateUndoButtons() {
  $('btn-undo').disabled = !st.undo.length;
  $('btn-redo').disabled = !st.redo.length;
}

function setTool(t) {
  if (st.editing && t !== 'text') endTextEdit();
  closePopover();
  if (t !== settings.tool) settings.prevTool = settings.tool;
  settings.tool = t;
  saveSettings();
  clearSelection();
  pasteMenu.hidden = true;
  st.cursor = null;
  renderToolbar();
  scheduleOverlay();
}

function swatch(color, on, onClick, label) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'swatch' + (on ? ' on' : '');
  b.style.setProperty('--c', inkColor(color));
  b.setAttribute('aria-label', label || `Colour ${color}`);
  b.addEventListener('click', onClick);
  return b;
}

function sep() {
  const d = document.createElement('div');
  d.className = 'sep';
  return d;
}

function hint(text) {
  const d = document.createElement('span');
  d.className = 'tool-hint';
  d.textContent = text;
  return d;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function setToolColor(t, c) {
  settings.tools[t].color = c;
  const palette = t === 'hl' ? HL_COLORS : PEN_COLORS;
  if (!palette.includes(c)) settings.custom[t] = c;
  saveSettings();
  if (t === 'text') updateEditingStyle({ color: c });
}

// ---- size buttons + size panel

function sizeButtons(t, labels) {
  const wrap = el('div', 'opt-group');
  const tool = settings.tools[t];
  const sizes = tool.sizes;
  sizes.forEach((s, i) => {
    const b = el('button', 'size-btn' + (tool.size === s ? ' on' : ''));
    b.type = 'button';
    b.setAttribute('aria-label', `${['Small', 'Medium', 'Large'][i]} (tap again to adjust)`);
    if (labels) b.innerHTML = `<span class="size-label">${labels[i]}</span>`;
    else b.innerHTML = `<span class="size-dot" style="width:${SIZE_DOTS[i]}px;height:${SIZE_DOTS[i]}px"></span>`;
    b.addEventListener('click', () => {
      if (isOpenFor(b)) return closePopover();
      if (tool.size === s) return sizePanel(b, t, i); // tap the chosen size again to fine-tune it
      tool.size = s;
      saveSettings();
      if (t === 'text') updateEditingStyle({ size: s });
      renderToolbar();
    });
    wrap.append(b);
  });
  return wrap;
}

function sliderRow(label, min, max, step, value, fmt, onInput) {
  const row = el('div', 'pop-row');
  const head = el('div', 'pop-row-head');
  const name = el('span', '', label);
  const val = el('span', 'pop-val', fmt(value));
  head.append(name, val);
  const input = el('input', 'slider');
  input.type = 'range';
  Object.assign(input, { min, max, step, value });
  input.addEventListener('input', () => {
    const v = Number(input.value);
    val.textContent = fmt(v);
    onInput(v);
  });
  row.append(head, input);
  return row;
}

/** Draws a sample stroke with the current tool settings. */
function drawPreview(cv, t) {
  const tool = settings.tools[t];
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = 248, H = 64;
  cv.width = W * dpr;
  cv.height = H * dpr;
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const pts = [];
  for (let i = 0; i <= 80; i++) {
    const u = i / 80;
    pts.push(16 + u * (W - 32), H / 2 + Math.sin(u * Math.PI * 2) * 14, Math.sin(u * Math.PI) * 0.85 + 0.1);
  }
  const s = { tool: t === 'hl' ? 'hl' : 'pen', color: tool.color, size: Math.min(tool.size, 26), pts };
  if (t === 'pen') Object.assign(s, { style: tool.style, sm: tool.smooth, alpha: tool.alpha });
  if (t === 'pencil') Object.assign(s, { style: 'pencil', sm: tool.smooth, alpha: (tool.alpha ?? 1) * 0.85 });
  ctx.globalAlpha = (t === 'hl' ? 0.38 : 1) * (s.alpha ?? 1);
  ctx.fillStyle = inkFill(ctx, s, inkColor(s.color));
  ctx.fill(getGeom(s).path);
}

function sizePanel(anchor, t, idx) {
  const tool = settings.tools[t];
  const box = el('div', 'pop');
  const [min, max, step] = SIZE_RANGES[t];
  let preview = null;
  if (isInkTool(t)) {
    preview = el('canvas', 'pop-preview');
    box.append(preview);
    drawPreview(preview, t);
  }
  const fmt = (v) => (t === 'eraser' ? `${Math.round(v)} px` : t === 'text' ? `${Math.round(v)} pt` : v.toFixed(1));
  box.append(sliderRow('Size', min, max, step, tool.sizes[idx], fmt, (v) => {
    tool.sizes[idx] = v;
    tool.size = v;
    saveSettings();
    if (t === 'text') updateEditingStyle({ size: v });
    if (preview) drawPreview(preview, t);
  }));
  if (t === 'pen') {
    const row = el('div', 'pop-row');
    row.append(el('div', 'pop-row-head', 'Pen type'));
    const seg = el('div', 'segmented full');
    for (const [v, label] of [['fine', 'Fineliner'], ['pen', 'Pen'], ['brush', 'Brush']]) {
      const b = el('button', tool.style === v ? 'on' : '', label);
      b.type = 'button';
      b.addEventListener('click', () => {
        tool.style = v;
        saveSettings();
        seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
        drawPreview(preview, t);
      });
      seg.append(b);
    }
    row.append(seg);
    box.append(row);
  }
  if (t === 'pen' || t === 'pencil') {
    // Smoothing: 0% = raw pen, 100% = very smooth (slightly more lag).
    const toPct = (sm) => Math.round(((sm - 0.1) / 0.65) * 100);
    box.append(sliderRow('Smoothing', 0, 100, 1, toPct(tool.smooth ?? DEFAULT_SMOOTH), (v) => `${Math.round(v)}%`, (v) => {
      tool.smooth = Math.round((0.1 + (v / 100) * 0.65) * 100) / 100;
      saveSettings();
      drawPreview(preview, t);
    }));
  }
  openPopover(anchor, box, { onClose: renderToolbar });
}

// ---- colour buttons + colour panel

function colorButtons(t, colors, withMore) {
  const wrap = el('div', 'opt-group');
  const cur = settings.tools[t].color;
  for (const c of colors) {
    wrap.append(swatch(c, c === cur, () => {
      setToolColor(t, c);
      renderToolbar();
    }));
  }
  if (withMore) {
    const custom = settings.custom[t];
    const more = el('button', 'swatch more' + (!colors.includes(cur) ? ' on' : ''));
    more.type = 'button';
    more.style.setProperty('--c', inkColor(colors.includes(cur) ? custom : cur));
    more.setAttribute('aria-label', 'More colours');
    more.addEventListener('click', () => {
      if (isOpenFor(more)) return closePopover();
      colorPanel(more, t);
    });
    wrap.append(more);
  }
  return wrap;
}

function colorPanel(anchor, t, onPick) {
  const tool = settings.tools[t];
  const box = el('div', 'pop');
  const pick = onPick || ((c) => setToolColor(t, c));
  const grid = el('div', 'color-grid' + (t === 'hl' ? ' hl' : ''));
  const cells = t === 'hl' ? HL_GRID : COLOR_GRID;
  const cur = onPick ? null : tool.color;
  for (const c of cells) {
    const b = el('button', 'cg-cell' + (c === cur ? ' on' : ''));
    b.type = 'button';
    b.style.setProperty('--c', inkColor(c));
    b.setAttribute('aria-label', c);
    b.addEventListener('click', () => {
      // Stays open so you can try colours; tap outside the panel to close it.
      pick(c);
      grid.querySelectorAll('.cg-cell').forEach((x) => x.classList.toggle('on', x === b));
      dot.style.background = inkColor(c);
    });
    grid.append(b);
  }
  box.append(grid);

  // Any colour (system colour picker).
  const custom = el('label', 'cg-custom');
  const dot = el('span', 'cg-dot');
  dot.style.background = inkColor(cur || settings.custom[t] || '#888888');
  const input = el('input');
  input.type = 'color';
  input.value = cur && /^#[0-9a-f]{6}$/i.test(cur) ? cur : settings.custom[t] || '#e07b00';
  input.addEventListener('input', () => {
    dot.style.background = input.value;
    grid.querySelectorAll('.cg-cell.on').forEach((x) => x.classList.remove('on'));
    pick(input.value);
  });
  custom.append(dot, el('span', '', 'Custom colour…'), input);
  box.append(custom);

  if ((t === 'pen' || t === 'pencil') && !onPick) {
    box.append(sliderRow('Opacity', 10, 100, 1, Math.round((tool.alpha ?? 1) * 100), (v) => `${Math.round(v)}%`, (v) => {
      tool.alpha = Math.round(v) / 100;
      saveSettings();
    }));
  }
  openPopover(anchor, box, { onClose: onPick ? null : renderToolbar });
}

function renderToolbar() {
  renderFavs();
  const t = settings.tool;
  document.querySelectorAll('#editor .tool').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
  stage.dataset.tool = t;
  const box = $('tool-opts');
  box.replaceChildren();
  if (isInkTool(t)) {
    box.append(colorButtons(t, t === 'hl' ? HL_COLORS : PEN_COLORS, true), sep(), sizeButtons(t));
  } else if (t === 'eraser') {
    const seg = el('div', 'segmented');
    for (const [mode, label] of [['stroke', 'Whole stroke'], ['precise', 'Precise']]) {
      const b = el('button', settings.eraserMode === mode ? 'on' : '', label);
      b.type = 'button';
      b.addEventListener('click', () => {
        settings.eraserMode = mode;
        saveSettings();
        renderToolbar();
      });
      seg.append(b);
    }
    box.append(seg, sep(), sizeButtons('eraser'));
  } else if (t === 'lasso') {
    box.append(hint('Circle or tap to select'));
    if (clipboard) {
      const b = el('button', 'btn ghost small', 'Paste');
      b.type = 'button';
      b.addEventListener('click', () => {
        const i = currentPageIndex();
        const w = clipboard.bbox[2] - clipboard.bbox[0];
        paste(i, (PAGE_W - w) / 2, st.cam.y - pageTop(i) + st.h / 3 / st.cam.z);
      });
      box.append(sep(), b);
    }
  } else if (t === 'text') {
    box.append(colorButtons('text', PEN_COLORS, true), sep(), sizeButtons('text', ['S', 'M', 'L']));
  } else if (t === 'tape') {
    const wrap = el('div', 'opt-group');
    for (const c of TAPE_COLORS) {
      wrap.append(swatch(c, settings.tools.tape.color === c, () => {
        settings.tools.tape.color = c;
        saveSettings();
        renderToolbar();
      }, 'Tape colour'));
    }
    box.append(wrap, sep(), hint('Tap tape to reveal'));
  } else if (t === 'hand') {
    box.append(hint('Drag to scroll · tap anything to move, resize or recolour it'));
  }
}

// ---------------------------------------------------------------------------
// Banner and toast

function showBanner(text, actions) {
  banner.replaceChildren();
  const span = document.createElement('span');
  span.textContent = text;
  banner.append(span);
  for (const a of actions) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = a.label;
    if (a.primary) b.className = 'primary';
    b.addEventListener('click', a.fn);
    banner.append(b);
  }
  banner.hidden = false;
}

function hideBanner() {
  banner.hidden = true;
}

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1800);
}

// ---------------------------------------------------------------------------
// Title, share, settings

async function renameNote() {
  const name = await promptDialog('Rename note', st.nb.name);
  if (!name) return;
  st.nb.name = name;
  $('nb-title').textContent = name;
  markNbDirty();
}

function toggleRow(label, hintText, checked, onChange) {
  const row = document.createElement('label');
  row.className = 'toggle';
  row.innerHTML = `<span class="toggle-text"><span>${label}</span><small>${hintText}</small></span><input type="checkbox" ${checked ? 'checked' : ''}><span class="switch"></span>`;
  row.querySelector('input').addEventListener('change', (e) => onChange(e.target.checked));
  return row;
}

function segmentedRow(label, options, current, onPick) {
  const row = el('div', 'seg-row');
  row.append(el('span', 'seg-row-label', label));
  const seg = el('div', 'segmented');
  for (const [v, text] of options) {
    const b = el('button', v === current ? 'on' : '', text);
    b.type = 'button';
    b.addEventListener('click', () => {
      seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      onPick(v);
    });
    seg.append(b);
  }
  row.append(seg);
  return row;
}

function menuButton(label, cls, fn) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'menu-row ' + (cls || '');
  b.textContent = label;
  b.addEventListener('click', () => {
    closeDialog();
    fn();
  });
  return b;
}

async function openShare() {
  endTextEdit();
  const body = document.createElement('div');
  body.className = 'menu';
  body.append(
    menuButton('Save as PDF / Print', '', async () => {
      await flush();
      printNotebook(st.nb, st.pages);
    }),
    menuButton('Export backup file', '', async () => {
      await flush();
      exportNotebooks([st.nb]);
    }),
  );
  const p = document.createElement('p');
  p.className = 'menu-hint';
  p.textContent = 'On iPad, choose "Save to Files" in the share sheet to keep a copy.';
  body.append(p);
  await openDialog({ title: 'Share', body, actions: [{ label: 'Close', value: null }] });
}

function section(title) {
  const d = document.createElement('div');
  d.className = 'menu-label';
  d.textContent = title;
  return d;
}

/** Dark mode switch, plus "Match iPad" which follows the system setting. */
function appearancePicker() {
  const wrap = el('div', 'menu-group');
  const darkRow = el('div', 'toggle');
  darkRow.innerHTML = '<span class="toggle-text"><span>Theme</span><small>Sun for light, moon for dark. PDFs always stay white.</small></span>';
  const ts = createThemeSwitch();
  darkRow.append(ts);
  const autoRow = toggleRow('Match iPad', 'Switch automatically with the iPad’s light/dark setting.', settings.theme === 'auto', (v) => {
    setTheme(v ? 'auto' : isDark() ? 'dark' : 'light');
    sync();
  });
  const sync = () => darkRow.classList.toggle('disabled', settings.theme === 'auto');
  sync();
  wrap.append(darkRow, autoRow);
  return wrap;
}

/** Shows what the problem log caught (errors, freezes, recovered input). */
async function openProblemLog() {
  const list = readLog();
  const box = el('div', 'log-list');
  if (!list.length) box.append(el('p', 'menu-hint', 'Nothing logged. If the app ever freezes, reopen it and look here.'));
  for (const x of list) {
    const row = el('div', 'log-row ' + x.kind);
    const d = new Date(x.t);
    row.append(el('div', 'log-head', `${d.toLocaleDateString()} ${d.toLocaleTimeString()} · ${x.kind}`), el('div', 'log-msg', x.msg));
    if (x.ctx) row.append(el('div', 'log-ctx', x.ctx));
    box.append(row);
  }
  const closes = readCloses();
  if (closes.length) {
    box.append(el('div', 'menu-label', 'Recent app closes (what happened just before)'));
    for (const x of closes.slice(0, 3)) {
      const row = el('div', 'log-row');
      row.append(el('div', 'log-head', new Date(x.t).toLocaleString()), el('div', 'log-ctx', x.msg), el('div', 'log-ctx', x.ctx));
      box.append(row);
    }
  }
  const text = () => [...list, ...closes.map((x) => ({ ...x, kind: 'close' }))].map((x) => `${new Date(x.t).toISOString()} ${x.kind}: ${x.msg} | ${x.ctx}`).join('\n');
  const r = await openDialog({
    title: 'Problem log', body: box, wide: true,
    actions: [{ label: 'Clear', value: 'clear' }, { label: 'Copy', value: 'copy' }, { label: 'Done', value: null, kind: 'primary' }],
  });
  if (r === 'clear') clearLog();
  if (r === 'copy') {
    try {
      await navigator.clipboard.writeText(text());
      toast('Copied');
    } catch {
      toast("Couldn't copy");
    }
  }
}

async function openMenu() {
  endTextEdit();
  const body = document.createElement('div');
  body.className = 'menu';
  body.append(
    section('Appearance'),
    appearancePicker(),
    ...(canFullScreen() ? [toggleRow('Full screen', 'Hides the clock and battery bar at the top. Starts on your first tap after opening the app.', settings.fullScreen, setFullScreen)] : []),
    section('Paper'),
    paperPicker(st.nb.paper, st.nb.paperColor, (v) => {
      Object.assign(st.nb, v);
      if (v.paper) settings.paper = v.paper;
      if (v.paperColor) settings.paperColor = v.paperColor;
      saveSettings();
      markNbDirty();
      render();
      api.onPagesChanged?.();
    }, isDark()),
    section('Writing'),
    toggleRow('Draw and hold for shapes', 'Hold the pen still to snap a line, circle or box. Keep moving to adjust it, lift to place it.', settings.shapeSnap, (v) => {
      settings.shapeSnap = v;
      saveSettings();
    }),
    toggleRow('Scribble to erase', 'Scratch back and forth over writing to delete it.', settings.scribbleErase, (v) => {
      settings.scribbleErase = v;
      saveSettings();
    }),
    section('Apple Pencil'),
    toggleRow('Press and hold for tools', 'Hold the Pencil still for a moment to open the tool wheel under it.', settings.holdMenu, (v) => {
      settings.holdMenu = v;
      saveSettings();
    }),
    toggleRow('Two-finger tap to undo', 'Two-finger tap = undo, three-finger tap = redo. Turn off if your palm sets it off.', settings.tapGestures, (v) => {
      settings.tapGestures = v;
      saveSettings();
    }),
    toggleRow('Finger double-tap', 'Double-tap with a finger to switch back to your previous tool.', settings.fingerDoubleTap, (v) => {
      settings.fingerDoubleTap = v;
      saveSettings();
    }),
    toggleRow('Pen pressure', 'Press harder for thicker lines.', settings.pressure, (v) => {
      settings.pressure = v;
      saveSettings();
    }),
    segmentedRow('Pressure sensitivity', [['light', 'Light'], ['normal', 'Normal'], ['firm', 'Firm']], settings.pressureCurve, (v) => {
      settings.pressureCurve = v;
      saveSettings();
    }),
    toggleRow('Favourites dock', 'Your saved pens on the side of the page. Drag or flick it to move it.', !settings.favHidden, (v) => {
      settings.favHidden = !v;
      saveSettings();
      renderFavs();
    }),
    toggleRow('Draw with finger', 'Off: one finger scrolls and only the Pencil draws.', settings.fingerDraw, (v) => {
      settings.fingerDraw = v;
      saveSettings();
    }),
  );
  const tips = document.createElement('p');
  tips.className = 'menu-hint';
  tips.textContent = 'Two-finger tap = undo · three-finger tap = redo · pinch to zoom · X key = previous tool.';
  body.append(tips);
  const n = readLog().filter((x) => x.kind !== 'recover').length;
  body.append(menuButton(n ? `Problem log (${n})` : 'Problem log', '', openProblemLog));
  await openDialog({ title: 'Note settings', body, actions: [{ label: 'Done', value: true, kind: 'primary' }] });
}
