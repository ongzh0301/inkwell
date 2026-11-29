// Page thumbnails sidebar: jump to a page, add, duplicate, reorder, bookmark, delete.

import { PAGE_W, PAGE_H } from './paper.js';
import { drawPage } from './render.js';
import * as db from './db.js';
import { $, freeCanvases } from './util.js';
import { openDialog, confirmDialog } from './dialog.js';
import { st, api, currentPageIndex, markDirty, syncPageIds, newPage, pageIndexById } from './core.js';

const THUMB_W = 124;
let panel, list;
let onlyBookmarks = false;
const pendingThumbs = new Set();
let thumbTimer = 0;
let lastCurrent = -1;

export function initPagesPanel() {
  panel = $('pages-panel');
  list = $('pages-list');
  $('pp-add').addEventListener('click', () => {
    const i = currentPageIndex() + 1;
    insertPage(i, newPage());
    api.jumpToPage(i);
  });
  $('pp-bookmarks').addEventListener('click', () => {
    onlyBookmarks = !onlyBookmarks;
    $('pp-bookmarks').classList.toggle('on', onlyBookmarks);
    rebuild();
  });
  api.onPagesChanged = () => !panel.hidden && rebuild();
  api.onPageChanged = (page) => {
    if (panel.hidden) return;
    pendingThumbs.add(page.id);
    clearTimeout(thumbTimer);
    thumbTimer = setTimeout(flushThumbs, 700);
  };
  api.afterRender = markCurrent;
  api.onNoteOpened = () => {
    onlyBookmarks = false;
    $('pp-bookmarks').classList.remove('on');
    if (!panel.hidden) rebuild();
  };
}

export function togglePagesPanel() {
  panel.hidden = !panel.hidden;
  if (panel.hidden) {
    freeCanvases(list); // page thumbnails aren't needed while the panel is closed
    freeCanvases(list);
  list.replaceChildren();
  }
  $('btn-pages').classList.toggle('on', !panel.hidden);
  if (!panel.hidden) rebuild();
}

function flushThumbs() {
  for (const id of pendingThumbs) {
    const el = list.querySelector(`[data-id="${id}"] canvas`);
    const page = st.pages.find((p) => p.id === id);
    if (el && page) drawThumb(el, page);
  }
  pendingThumbs.clear();
}

function drawThumb(cv, page) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = Math.round(THUMB_W * dpr);
  cv.height = Math.round(THUMB_W * (PAGE_H / PAGE_W) * dpr);
  const ctx = cv.getContext('2d');
  const s = cv.width / PAGE_W;
  ctx.setTransform(s, 0, 0, s, 0, 0);
  drawPage(ctx, page, st.nb, s, null, {});
}

function markCurrent() {
  if (panel.hidden) return;
  const cur = currentPageIndex();
  if (cur === lastCurrent && list.querySelector('.pp-item.current')) return;
  lastCurrent = cur;
  const id = st.pages[cur]?.id;
  list.querySelectorAll('.pp-item').forEach((el) => el.classList.toggle('current', el.dataset.id === id));
}

function rebuild() {
  if (!st.open) return;
  list.replaceChildren();
  lastCurrent = -1;
  st.pages.forEach((page, i) => {
    if (onlyBookmarks && !page.bm) return;
    const item = document.createElement('div');
    item.className = 'pp-item';
    item.dataset.id = page.id;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pp-thumb';
    btn.setAttribute('aria-label', `Go to page ${i + 1}`);
    const cv = document.createElement('canvas');
    btn.append(cv);
    btn.addEventListener('click', () => api.jumpToPage(pageIndexById(page.id)));
    const meta = document.createElement('div');
    meta.className = 'pp-meta';
    meta.innerHTML = `<span class="pp-num">${i + 1}</span>${page.bm ? '<svg class="pp-star" viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg>' : ''}`;
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'icon-btn tiny';
    more.setAttribute('aria-label', `Page ${i + 1} options`);
    more.innerHTML = '<svg viewBox="0 0 24 24" class="filled"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>';
    more.addEventListener('click', () => pageMenu(page));
    meta.append(more);
    item.append(btn, meta);
    list.append(item);
    drawThumb(cv, page);
  });
  if (!list.children.length) {
    const p = document.createElement('p');
    p.className = 'pp-empty';
    p.textContent = onlyBookmarks ? 'No bookmarked pages yet. Use a page’s ••• menu to bookmark it.' : '';
    list.append(p);
  }
  markCurrent();
}

function insertPage(i, page) {
  st.pages.splice(i, 0, page);
  markDirty(page);
  syncPageIds();
  api.render();
}

async function pageMenu(page) {
  const i = pageIndexById(page.id);
  const last = st.pages.length - 1;
  const actions = [
    { label: page.bm ? 'Remove bookmark' : 'Bookmark', value: 'bm' },
    { label: 'Insert page after', value: 'insert' },
    { label: 'Duplicate', value: 'dup' },
  ];
  if (i > 0) actions.push({ label: 'Move up', value: 'up' });
  if (i < last) actions.push({ label: 'Move down', value: 'down' });
  actions.push({ label: st.pages.length === 1 ? 'Clear page' : 'Delete page', value: 'delete', kind: 'danger' });
  const v = await openDialog({ title: `Page ${i + 1}`, actions, vertical: true });
  if (!v) return;
  if (v === 'bm') {
    page.bm = !page.bm;
    markDirty(page);
    rebuild();
    api.toast(page.bm ? 'Page bookmarked' : 'Bookmark removed');
  } else if (v === 'insert') {
    insertPage(i + 1, newPage());
    api.jumpToPage(i + 1);
  } else if (v === 'dup') {
    insertPage(i + 1, { ...newPage(), strokes: page.strokes.slice(), items: page.items.slice() });
    api.jumpToPage(i + 1);
  } else if (v === 'up' || v === 'down') {
    const j = v === 'up' ? i - 1 : i + 1;
    st.pages.splice(i, 1);
    st.pages.splice(j, 0, page);
    syncPageIds();
    api.jumpToPage(j);
  } else if (v === 'delete') {
    const only = st.pages.length === 1;
    const ok = await confirmDialog(
      only ? 'Clear this page?' : `Delete page ${i + 1}?`,
      only ? 'Everything on this page will be erased.' : 'This page and everything on it will be deleted. This cannot be undone.',
      only ? 'Clear' : 'Delete',
    );
    if (!ok) return;
    api.clearSelection();
    if (only) {
      page.strokes = [];
      page.items = [];
      markDirty(page);
    } else {
      st.pages.splice(i, 1);
      st.dirty.delete(page.id);
      await db.deletePage(page.id);
      syncPageIds();
    }
    api.render();
  }
}
