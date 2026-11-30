// Shared editor state, camera maths, saving and undo.
// Other editor modules import `st` and call each other through `api`
// (filled in by editor.js) so there are no circular imports.

import { PAGE_W, PAGE_H, PAGE_GAP } from './paper.js';
import * as db from './db.js';
import { clamp, uid } from './util.js';
import { logEvent } from './diag.js';

export const MARGIN = 20;
const UNDO_LIMIT = 200;

export const st = {
  open: false,
  nb: null,
  pages: [],
  cam: { x: 0, y: 0, z: 1 },
  fitZ: 1,
  w: 0,
  h: 0,
  dpr: 1,
  left: 0,
  top: 0,
  undo: [],
  redo: [],
  dirty: new Set(),
  ver: new Map(),  // pageId -> change counter (tells cached page pictures they're out of date)
  nbDirty: false,
  saveTimer: 0,
  action: null,
  touches: new Map(),
  gesture: null,
  momentum: 0,
  mousePan: null,
  selection: null,
  cursor: null,
  editing: null,   // text item being typed
  cardDraft: null, // flashcard waiting for its answer
  rec: null,       // audio recording in progress
  play: null,      // recording loaded in the player
};

/** Filled in by editor.js: requestRender, render, scheduleOverlay, clearSelection, jumpToPage, refreshToolbar, toast, ... */
export const api = {};

export const pageTop = (i) => i * (PAGE_H + PAGE_GAP);
export const pageById = (id) => st.pages.find((p) => p.id === id);
export const pageIndexById = (id) => st.pages.findIndex((p) => p.id === id);
export const zMin = () => st.fitZ * 0.35;
export const zMax = () => Math.max(st.fitZ * 6, 4);

export function local(e) {
  return { x: e.clientX - st.left, y: e.clientY - st.top };
}

export function toWorld(p) {
  return { x: p.x / st.cam.z + st.cam.x, y: p.y / st.cam.z + st.cam.y };
}

/** Page-local point -> stage (CSS px) point. */
export function toScreen(pageIndex, x, y) {
  return { x: (x - st.cam.x) * st.cam.z, y: (pageTop(pageIndex) + y - st.cam.y) * st.cam.z };
}

export function pageIndexAt(wy) {
  return clamp(Math.floor((wy + PAGE_GAP / 2) / (PAGE_H + PAGE_GAP)), 0, st.pages.length - 1);
}

export function currentPageIndex() {
  return pageIndexAt(st.cam.y + st.h / 2 / st.cam.z);
}

export function setPageTransform(ctx, i) {
  const { x, y, z } = st.cam, d = st.dpr;
  ctx.setTransform(d * z, 0, 0, d * z, -x * z * d, (pageTop(i) - y) * z * d);
}

export function clampCam() {
  const c = st.cam;
  c.z = clamp(c.z, zMin(), zMax());
  const vw = st.w / c.z, vh = st.h / c.z, m = MARGIN / c.z;
  if (PAGE_W + 2 * m <= vw) c.x = (PAGE_W - vw) / 2;
  else c.x = clamp(c.x, -m, PAGE_W - vw + m);
  const total = st.pages.length * (PAGE_H + PAGE_GAP) - PAGE_GAP;
  const minY = -m;
  c.y = clamp(c.y, minY, Math.max(minY, total - vh + m * 3));
}

// ---------------------------------------------------------------------------
// Saving

export function markDirty(page) {
  st.ver.set(page.id, (st.ver.get(page.id) || 0) + 1);
  st.dirty.add(page.id);
  st.nbDirty = true;
  scheduleSave();
  if (api.onPageChanged) api.onPageChanged(page);
}

export function markNbDirty() {
  st.nbDirty = true;
  scheduleSave();
}

// Saving copies the whole page into storage, so wait until you pause writing
// (it's also saved when you leave the note or switch apps).
function scheduleSave() {
  clearTimeout(st.saveTimer);
  st.saveTimer = setTimeout(flush, 1200);
}

export async function flush() {
  clearTimeout(st.saveTimer);
  st.saveTimer = 0;
  if (!st.nb) return;
  const ids = [...st.dirty];
  st.dirty.clear();
  const writes = [];
  for (const id of ids) {
    const p = pageById(id);
    if (p) writes.push(db.putPage(p));
  }
  if (ids.length || st.nbDirty) {
    st.nb.updated = Date.now();
    st.nbDirty = false;
    writes.push(db.putNotebook(st.nb));
  }
  try {
    await Promise.all(writes);
  } catch (err) {
    console.error('Save failed', err);
    logEvent('save', `save failed: ${err && (err.message || err.name || err)}`);
    for (const id of ids) st.dirty.add(id);
    st.nbDirty = true;
    clearTimeout(st.saveTimer);
    st.saveTimer = setTimeout(flush, 3000); // try again shortly
  }
}

// ---------------------------------------------------------------------------
// Undo. Page objects are never changed in place: an edit replaces the object.
// So a step only needs to keep the before/after lists of the pages it touched.

export function beginTx() {
  return new Map();
}

export function touch(tx, page) {
  if (!tx.has(page.id)) tx.set(page.id, { page, strokes: page.strokes.slice(), items: page.items.slice() });
}

const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

export function commitTx(tx) {
  const changes = [];
  for (const { page, strokes, items } of tx.values()) {
    const ch = { pageId: page.id };
    if (!sameList(strokes, page.strokes)) ch.strokes = [strokes, page.strokes.slice()];
    if (!sameList(items, page.items)) ch.items = [items, page.items.slice()];
    if (ch.strokes || ch.items) {
      changes.push(ch);
      markDirty(page);
    }
  }
  if (changes.length) {
    st.undo.push(changes);
    if (st.undo.length > UNDO_LIMIT) st.undo.shift();
    st.redo.length = 0;
    api.updateUndoButtons?.();
  }
  return changes.length > 0;
}

function applyChanges(changes, side) {
  for (const ch of changes) {
    const p = pageById(ch.pageId);
    if (!p) continue;
    if (ch.strokes) p.strokes = ch.strokes[side].slice();
    if (ch.items) p.items = ch.items[side].slice();
    markDirty(p);
  }
}

export function undo() {
  if (st.action || !st.undo.length) return;
  api.endTextEdit?.();
  api.clearSelection?.();
  const ch = st.undo.pop();
  applyChanges(ch, 0);
  st.redo.push(ch);
  api.updateUndoButtons?.();
  api.render?.();
}

export function redo() {
  if (st.action || !st.redo.length) return;
  api.endTextEdit?.();
  api.clearSelection?.();
  const ch = st.redo.pop();
  applyChanges(ch, 1);
  st.undo.push(ch);
  api.updateUndoButtons?.();
  api.render?.();
}

// ---------------------------------------------------------------------------
// Pages

export function newPage() {
  return { id: uid(), notebookId: st.nb.id, strokes: [], items: [], bm: false };
}

export function syncPageIds() {
  st.nb.pageIds = st.pages.map((p) => p.id);
  markNbDirty();
  api.onPagesChanged?.();
}
