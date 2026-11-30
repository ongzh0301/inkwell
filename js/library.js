// Library: subjects sidebar, search, sort, note grid and the Review screen.

import * as db from './db.js';
import { PAGE_W, PAGE_H, paperPicker } from './paper.js';
import { drawPage } from './render.js';
import { isDue } from './srs.js';
import { settings, saveSettings } from './settings.js';
import { uid, fmtDate, $, freeCanvases } from './util.js';
import { openDialog, promptDialog, confirmDialog, alertDialog, closeDialog } from './dialog.js';
import { exportNotebooks, importBackup, printNotebook } from './export.js';
import { startReview } from './review.js';
import { createThemeSwitch, isDark } from './theme.js';
import { openPopover, closePopover, isOpenFor } from './popover.js';

const SORTS = [['updated', 'Date edited'], ['created', 'Date created'], ['name', 'Name']];

function updateSortLabel() {
  $('lib-sort-label').textContent = (SORTS.find(([v]) => v === settings.sort) || SORTS[0])[1];
}

const SUBJECT_COLORS = ['#2457d6', '#d63a3a', '#1f9254', '#e08a00', '#7b3fd1', '#0e8f9e', '#d6478c', '#6b6b74'];

let onOpenCb = () => {};
let view = { kind: 'all', subjectId: null };
let query = '';
let notes = [];
let subjects = [];
let cards = [];

export function initLibrary({ onOpen }) {
  onOpenCb = (id) => {
    freeCanvases($('nb-grid')); // thumbnails are redrawn when you come back; free their memory while writing
    onOpen(id);
  };
  $('btn-new').addEventListener('click', newNote);
  $('btn-import').addEventListener('click', () => $('import-file').click());
  $('btn-backup').addEventListener('click', async () => {
    if (!notes.length) return alertDialog('Nothing to back up', 'Create a note first.');
    exportNotebooks(notes.slice().sort((a, b) => b.updated - a.updated));
  });
  $('btn-add-subject').addEventListener('click', addSubject);
  $('theme-switch-slot').replaceWith(createThemeSwitch());
  window.addEventListener('themechange', () => {
    if (!$('library').hidden) renderMain();
  });
  $('btn-side').addEventListener('click', () => $('library').classList.toggle('side-open'));
  $('lib-scrim').addEventListener('click', () => $('library').classList.remove('side-open'));
  $('lib-search').addEventListener('input', (e) => {
    query = e.target.value.trim().toLowerCase();
    renderMain();
  });
  const sort = $('lib-sort');
  updateSortLabel();
  sort.addEventListener('click', () => {
    if (isOpenFor(sort)) return closePopover();
    const list = document.createElement('div');
    list.className = 'pop pop-list';
    for (const [v, label] of SORTS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pop-item' + (settings.sort === v ? ' on' : '');
      b.innerHTML = '<svg class="check" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
      b.append(label);
      b.addEventListener('click', () => {
        settings.sort = v;
        saveSettings();
        updateSortLabel();
        closePopover();
        renderMain();
      });
      list.append(b);
    }
    openPopover(sort, list, { align: 'end' });
  });
  $('import-file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const n = await importBackup(f);
      await showLibrary();
      alertDialog('Import complete', `${n} note${n === 1 ? '' : 's'} added.`);
    } catch (err) {
      alertDialog('Import failed', err.message || String(err));
    }
  });
  document.querySelectorAll('#library .side-item[data-view]').forEach((b) =>
    b.addEventListener('click', () => setView({ kind: b.dataset.view, subjectId: null })),
  );
}

export async function showLibrary() {
  [notes, subjects, cards] = await Promise.all([db.listNotebooks(), db.listSubjects(), db.listCards()]);
  subjects.sort((a, b) => a.created - b.created);
  if (view.kind === 'subject' && !subjects.some((s) => s.id === view.subjectId)) view = { kind: 'all', subjectId: null };
  renderSidebar();
  renderMain();
}

function setView(v) {
  view = v;
  query = '';
  $('lib-search').value = '';
  $('library').classList.remove('side-open');
  renderSidebar();
  renderMain();
}

// ---------------------------------------------------------------------------
// Sidebar

function renderSidebar() {
  const dueN = cards.filter(isDue).length;
  document.querySelectorAll('#library .side-item[data-view]').forEach((b) => {
    b.classList.toggle('on', view.kind === b.dataset.view);
  });
  $('count-all').textContent = notes.length || '';
  $('count-unfiled').textContent = notes.filter((n) => !n.subjectId).length || '';
  const badge = $('badge-review');
  badge.textContent = dueN || '';
  badge.hidden = !dueN;

  const list = $('subject-list');
  list.replaceChildren();
  for (const s of subjects) {
    const row = document.createElement('div');
    row.className = 'side-row';
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'side-item' + (view.kind === 'subject' && view.subjectId === s.id ? ' on' : '');
    const count = notes.filter((n) => n.subjectId === s.id).length;
    b.innerHTML = `<span class="subj-dot" style="background:${s.color}"></span><span class="side-label"></span><span class="side-count">${count || ''}</span>`;
    b.querySelector('.side-label').textContent = s.name;
    b.addEventListener('click', () => setView({ kind: 'subject', subjectId: s.id }));
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'icon-btn tiny side-more';
    more.setAttribute('aria-label', `${s.name} options`);
    more.innerHTML = '<svg viewBox="0 0 24 24" class="filled"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>';
    more.addEventListener('click', () => subjectMenu(s));
    row.append(b, more);
    list.append(row);
  }
  if (!subjects.length) {
    const p = document.createElement('p');
    p.className = 'side-empty';
    p.textContent = 'Group notes by class, e.g. Biology.';
    list.append(p);
  }
}

function subjectEditor(name, color) {
  const body = document.createElement('div');
  body.className = 'menu';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'text-input';
  input.placeholder = 'Subject name';
  input.value = name;
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      closeDialog('ok');
    }
  });
  const colors = document.createElement('div');
  colors.className = 'color-row';
  let picked = color;
  for (const c of SUBJECT_COLORS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch' + (c === color ? ' on' : '');
    b.style.setProperty('--c', c);
    b.setAttribute('aria-label', 'Subject colour');
    b.addEventListener('click', () => {
      picked = c;
      colors.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('on', x === b));
    });
    colors.append(b);
  }
  body.append(input, colors);
  return { body, get: () => ({ name: input.value.trim(), color: picked }) };
}

async function addSubject() {
  const ed = subjectEditor('', SUBJECT_COLORS[subjects.length % SUBJECT_COLORS.length]);
  const v = await openDialog({
    title: 'New subject',
    body: ed.body,
    actions: [{ label: 'Cancel', value: null }, { label: 'Create', value: 'ok', kind: 'primary' }],
  });
  if (v !== 'ok') return;
  const { name, color } = ed.get();
  if (!name) return;
  const s = { id: uid(), name, color, created: Date.now() };
  await db.putSubject(s);
  subjects.push(s);
  setView({ kind: 'subject', subjectId: s.id });
}

async function subjectMenu(s) {
  const v = await openDialog({
    title: s.name,
    vertical: true,
    actions: [
      { label: 'Rename / colour', value: 'edit' },
      { label: 'Delete subject', value: 'delete', kind: 'danger' },
    ],
  });
  if (v === 'edit') {
    const ed = subjectEditor(s.name, s.color);
    const r = await openDialog({
      title: 'Edit subject',
      body: ed.body,
      actions: [{ label: 'Cancel', value: null }, { label: 'Save', value: 'ok', kind: 'primary' }],
    });
    if (r !== 'ok') return;
    const { name, color } = ed.get();
    if (name) s.name = name;
    s.color = color;
    await db.putSubject(s);
    showLibrary();
  } else if (v === 'delete') {
    const ok = await confirmDialog(`Delete "${s.name}"?`, 'The subject is removed. Its notes are kept and moved to Unfiled.');
    if (!ok) return;
    for (const n of notes.filter((x) => x.subjectId === s.id)) {
      n.subjectId = null;
      await db.putNotebook(n);
    }
    await db.deleteSubject(s.id);
    if (view.subjectId === s.id) view = { kind: 'all', subjectId: null };
    showLibrary();
  }
}

// ---------------------------------------------------------------------------
// Main area

function visibleNotes() {
  let list = notes;
  if (query) list = list.filter((n) => n.name.toLowerCase().includes(query));
  else if (view.kind === 'subject') list = list.filter((n) => n.subjectId === view.subjectId);
  else if (view.kind === 'unfiled') list = list.filter((n) => !n.subjectId);
  const s = settings.sort;
  return list.slice().sort((a, b) =>
    s === 'name' ? a.name.localeCompare(b.name, undefined, { numeric: true }) : s === 'created' ? b.created - a.created : b.updated - a.updated,
  );
}

function renderMain() {
  const title = $('lib-title');
  const reviewEl = $('review-view');
  const grid = $('nb-grid');
  const empty = $('lib-empty');
  const isReview = view.kind === 'review' && !query;
  reviewEl.hidden = !isReview;
  grid.hidden = isReview;
  $('lib-sort').hidden = isReview;
  if (isReview) {
    title.textContent = 'Review';
    empty.hidden = true;
    renderReview();
    return;
  }
  const subj = view.kind === 'subject' ? subjects.find((s) => s.id === view.subjectId) : null;
  title.textContent = query ? 'Search' : subj ? subj.name : view.kind === 'unfiled' ? 'Unfiled' : 'All Notes';
  const list = visibleNotes();
  freeCanvases(grid); // old thumbnails
  grid.replaceChildren();
  for (const nb of list) grid.append(noteCard(nb));
  empty.hidden = list.length > 0;
  empty.querySelector('.empty-title').textContent = query ? 'No matching notes' : 'No notes here yet';
  empty.querySelector('.empty-sub').textContent = query ? 'Try a different word.' : 'Tap “New Note” to start writing.';
}

function noteCard(nb) {
  const el = document.createElement('div');
  el.className = 'nb-card';
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'nb-open';
  open.setAttribute('aria-label', `Open ${nb.name}`);
  const cv = document.createElement('canvas');
  cv.className = 'nb-thumb';
  open.append(cv);
  open.addEventListener('click', () => onOpenCb(nb.id));

  const meta = document.createElement('div');
  meta.className = 'nb-meta';
  const text = document.createElement('div');
  text.className = 'nb-text';
  const name = document.createElement('div');
  name.className = 'nb-name';
  name.textContent = nb.name;
  const sub = document.createElement('div');
  sub.className = 'nb-date';
  const subj = subjects.find((s) => s.id === nb.subjectId);
  if (subj && view.kind !== 'subject') {
    const tag = document.createElement('span');
    tag.className = 'nb-subj';
    tag.innerHTML = `<span class="subj-dot" style="background:${subj.color}"></span>`;
    tag.append(subj.name);
    sub.append(tag);
  }
  const date = document.createElement('span');
  date.textContent = fmtDate(nb.updated);
  sub.append(date);
  if (nb.recordings.length) {
    const mic = document.createElement('span');
    mic.className = 'nb-mic';
    mic.title = 'Has audio';
    mic.innerHTML = '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M6 11a6 6 0 0012 0M12 17v3"/></svg>';
    sub.append(mic);
  }
  text.append(name, sub);
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'icon-btn small';
  more.setAttribute('aria-label', 'Note options');
  more.innerHTML = '<svg viewBox="0 0 24 24" class="filled"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>';
  more.addEventListener('click', () => noteMenu(nb));
  meta.append(text, more);
  el.append(open, meta);
  requestAnimationFrame(() => drawThumb(cv, nb));
  return el;
}

async function drawThumb(cv, nb) {
  const w = cv.clientWidth || 180;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = Math.round(w * dpr);
  cv.height = Math.round((w * PAGE_H) / PAGE_W * dpr);
  const page = nb.pageIds.length ? await db.getPage(nb.pageIds[0]) : null;
  const ctx = cv.getContext('2d');
  const s = cv.width / PAGE_W;
  ctx.setTransform(s, 0, 0, s, 0, 0);
  drawPage(ctx, page || { strokes: [], items: [] }, nb, s, null, {});
}

/**
 * New note sheet: name, subject, paper template and colour in one place.
 * Everything is pre-filled (today's date, the subject you're looking at, the
 * paper you used last), so a single tap on "Create" is enough.
 */
async function newNote() {
  const now = Date.now();
  const defaultName = `Note ${new Date(now).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}`;
  let paper = settings.paper, paperColor = settings.paperColor;
  let subjectId = view.kind === 'subject' ? view.subjectId : null;

  const body = document.createElement('div');
  body.className = 'nn';

  const name = document.createElement('input');
  name.type = 'text';
  name.className = 'text-input nn-name';
  name.value = defaultName;
  name.setAttribute('aria-label', 'Note name');
  name.addEventListener('focus', () => name.select());
  name.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      closeDialog('create');
    }
  });
  body.append(name);

  if (subjects.length) {
    const label = document.createElement('div');
    label.className = 'menu-label';
    label.textContent = 'Subject';
    const chips = document.createElement('div');
    chips.className = 'chips';
    const chip = (id, text, color) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip' + (subjectId === id ? ' on' : '');
      if (color) b.innerHTML = `<span class="subj-dot" style="background:${color}"></span>`;
      b.append(text);
      b.addEventListener('click', () => {
        subjectId = id;
        chips.querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === b));
      });
      return b;
    };
    chips.append(chip(null, 'None'));
    for (const s of subjects) chips.append(chip(s.id, s.name, s.color));
    body.append(label, chips);
  }

  const tl = document.createElement('div');
  tl.className = 'menu-label';
  tl.textContent = 'Paper';
  const picker = paperPicker(paper, paperColor, (v) => {
    if (v.paper) paper = v.paper;
    if (v.paperColor) paperColor = v.paperColor;
  }, isDark(), { size: 'large' });
  // Double-tap a template to create the note straight away.
  picker.querySelector('.paper-picker').addEventListener('dblclick', (e) => {
    if (e.target.closest('.paper-opt')) closeDialog('create');
  });
  body.append(tl, picker);

  const v = await openDialog({
    title: 'New note',
    body,
    wide: true,
    actions: [
      { label: 'Cancel', value: null },
      { label: 'Create note', value: 'create', kind: 'primary' },
    ],
  });
  if (v !== 'create') return;
  settings.paper = paper;
  settings.paperColor = paperColor;
  saveSettings();
  const nb = {
    id: uid(),
    name: name.value.trim() || defaultName,
    subjectId,
    paper,
    paperColor,
    pageIds: [],
    recordings: [],
    created: now,
    updated: now,
  };
  const page = { id: uid(), notebookId: nb.id, strokes: [], items: [] };
  nb.pageIds.push(page.id);
  await db.putPage(page);
  await db.putNotebook(nb);
  onOpenCb(nb.id);
}

async function noteMenu(nb) {
  const v = await openDialog({
    title: nb.name,
    vertical: true,
    actions: [
      { label: 'Open', value: 'open' },
      { label: 'Rename', value: 'rename' },
      { label: 'Move to subject…', value: 'move' },
      { label: 'Save as PDF / Print', value: 'pdf' },
      { label: 'Export backup file', value: 'export' },
      { label: 'Delete note', value: 'delete', kind: 'danger' },
    ],
  });
  if (v === 'open') onOpenCb(nb.id);
  else if (v === 'rename') {
    const name = await promptDialog('Rename note', nb.name);
    if (!name) return;
    nb.name = name;
    await db.putNotebook(nb);
    showLibrary();
  } else if (v === 'move') {
    const actions = subjects.map((s) => ({ label: s.name, value: s.id }));
    actions.push({ label: 'No subject (Unfiled)', value: '__none' });
    const to = await openDialog({ title: 'Move to', vertical: true, actions });
    if (!to) return;
    nb.subjectId = to === '__none' ? null : to;
    await db.putNotebook(nb);
    showLibrary();
  } else if (v === 'pdf') {
    printNotebook(nb, await db.getPages(nb));
  } else if (v === 'export') {
    exportNotebooks([nb]);
  } else if (v === 'delete') {
    const ok = await confirmDialog(`Delete "${nb.name}"?`, 'The note, its pages, audio and flashcards will be deleted. This cannot be undone.');
    if (!ok) return;
    await db.deleteNotebook(nb.id);
    showLibrary();
  }
}

// ---------------------------------------------------------------------------
// Review screen

function renderReview() {
  const el = $('review-view');
  el.replaceChildren();
  const due = cards.filter(isDue);
  const byNote = new Map();
  for (const c of cards) {
    if (!byNote.has(c.noteId)) byNote.set(c.noteId, []);
    byNote.get(c.noteId).push(c);
  }

  const hero = document.createElement('div');
  hero.className = 'rv-hero';
  hero.innerHTML = `
    <div class="rv-hero-num">${due.length}</div>
    <div class="rv-hero-text">
      <div class="rv-hero-title">card${due.length === 1 ? '' : 's'} due today</div>
      <div class="rv-hero-sub">${cards.length} flashcard${cards.length === 1 ? '' : 's'} in ${byNote.size} note${byNote.size === 1 ? '' : 's'}</div>
    </div>`;
  const go = document.createElement('button');
  go.type = 'button';
  go.className = 'btn primary big';
  go.textContent = due.length ? 'Start review' : 'All caught up';
  go.disabled = !due.length;
  go.addEventListener('click', async () => {
    await startReview(due.sort((a, b) => a.due - b.due), 'All subjects');
    showLibrary();
  });
  hero.append(go);
  el.append(hero);

  if (!cards.length) {
    const p = document.createElement('div');
    p.className = 'empty';
    p.innerHTML = `<p class="empty-title">No flashcards yet</p>
      <p class="empty-sub">In a note, pick the lasso, circle a question, tap <b>Flashcard</b>, then circle the answer.</p>`;
    el.append(p);
    return;
  }

  const list = document.createElement('div');
  list.className = 'rv-list';
  for (const [noteId, cs] of byNote) {
    const nb = notes.find((n) => n.id === noteId);
    if (!nb) continue;
    const d = cs.filter(isDue);
    const subj = subjects.find((s) => s.id === nb.subjectId);
    const row = document.createElement('div');
    row.className = 'rv-row';
    const info = document.createElement('div');
    info.className = 'rv-row-info';
    const n = document.createElement('div');
    n.className = 'rv-row-name';
    if (subj) n.innerHTML = `<span class="subj-dot" style="background:${subj.color}"></span>`;
    n.append(nb.name);
    const s = document.createElement('div');
    s.className = 'rv-row-sub';
    s.textContent = `${cs.length} card${cs.length === 1 ? '' : 's'} · ${d.length} due`;
    info.append(n, s);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn ' + (d.length ? 'primary' : 'ghost');
    b.textContent = d.length ? `Review ${d.length}` : 'Practise';
    b.addEventListener('click', async () => {
      if (d.length) await startReview(d, nb.name);
      else await startReview(cs.slice().sort(() => Math.random() - 0.5), nb.name, { practice: true });
      showLibrary();
    });
    row.append(info, b);
    list.append(row);
  }
  el.append(list);
}
