// Study tools inside a note: flashcards made with the lasso, and study tape.

import * as db from './db.js';
import { snapshot } from './render.js';
import { newCardFields, isDue } from './srs.js';
import { uid, $ } from './util.js';
import { openDialog, closeDialog, promptDialog, confirmDialog } from './dialog.js';
import { startReview } from './review.js';
import { st, api, markDirty } from './core.js';

export function initStudy() {
  $('btn-study').addEventListener('click', openStudy);
  api.startCard = startCardFromSelection;
  api.onLassoSelected = onLassoSelected;
}

// ---------------------------------------------------------------------------
// Making flashcards: lasso the question -> "Flashcard" -> lasso the answer.

function startCardFromSelection() {
  const o = api.getSelectionObjects();
  if (!o) return;
  st.cardDraft = { front: snapshot(o.strokes, o.items, o.bbox), noteId: st.nb.id };
  api.clearSelection();
  if (st.editing) api.endTextEdit();
  api.setTool('lasso');
  api.showBanner('Question saved. Now circle the answer.', [
    { label: 'Type answer', fn: typeAnswer },
    { label: 'Cancel', fn: cancelDraft },
  ]);
}

function onLassoSelected() {
  if (!st.cardDraft) return false;
  const o = api.getSelectionObjects();
  if (!o) return false;
  const draft = st.cardDraft;
  st.cardDraft = null;
  api.hideBanner();
  api.clearSelection();
  saveCard(draft, snapshot(o.strokes, o.items, o.bbox), '');
  return true;
}

async function typeAnswer() {
  const draft = st.cardDraft;
  if (!draft) return;
  const text = await promptDialog('Answer', '', 'Add card');
  if (!text) return;
  st.cardDraft = null;
  api.hideBanner();
  saveCard(draft, null, text);
}

function cancelDraft() {
  st.cardDraft = null;
  api.hideBanner();
}

/** draft.front and backPromise are snapshot promises (pictures are made in the background). */
async function saveCard(draft, backPromise, backText) {
  try {
    const front = uid();
    await db.putBlob(front, await draft.front);
    let back = null;
    const backBlob = backPromise ? await backPromise : null;
    if (backBlob) {
      back = uid();
      await db.putBlob(back, backBlob);
    }
    await db.putCard({ id: uid(), noteId: draft.noteId, front, back, backText, created: Date.now(), ...newCardFields() });
    api.toast('Flashcard added');
  } catch (err) {
    console.error(err);
    api.toast('Flashcard could not be saved');
  }
}

// ---------------------------------------------------------------------------
// Study sheet

function setAllTape(hidden) {
  for (const page of st.pages) {
    if (!page.items.some((it) => it.type === 'tape' && it.hidden !== hidden)) continue;
    page.items = page.items.map((it) => (it.type === 'tape' ? { ...it, hidden } : it));
    markDirty(page);
  }
  api.render();
}

async function openStudy() {
  api.endTextEdit();
  const cards = await db.listCards(st.nb.id);
  cards.sort((a, b) => a.created - b.created);
  const due = cards.filter(isDue);
  const tapes = st.pages.flatMap((p) => p.items.filter((it) => it.type === 'tape'));

  const body = document.createElement('div');
  body.className = 'study';

  // Flashcards
  const fc = document.createElement('section');
  fc.className = 'study-sec';
  fc.innerHTML = `
    <div class="study-head">
      <div><h3>Flashcards</h3><p>${cards.length} card${cards.length === 1 ? '' : 's'} · <b>${due.length} due</b></p></div>
    </div>`;
  const fcBtns = document.createElement('div');
  fcBtns.className = 'study-btns';
  const reviewDue = document.createElement('button');
  reviewDue.type = 'button';
  reviewDue.className = 'btn primary';
  reviewDue.textContent = due.length ? `Review ${due.length} due` : 'Nothing due';
  reviewDue.disabled = !due.length;
  reviewDue.addEventListener('click', () => {
    closeDialog();
    startReview(due, st.nb.name);
  });
  const reviewAll = document.createElement('button');
  reviewAll.type = 'button';
  reviewAll.className = 'btn ghost';
  reviewAll.textContent = 'Practise all';
  reviewAll.disabled = !cards.length;
  reviewAll.addEventListener('click', () => {
    closeDialog();
    startReview(cards.slice().sort(() => Math.random() - 0.5), st.nb.name, { practice: true });
  });
  fcBtns.append(reviewDue, reviewAll);
  fc.append(fcBtns);

  if (cards.length) {
    const grid = document.createElement('div');
    grid.className = 'card-grid';
    for (const c of cards) {
      const cell = document.createElement('div');
      cell.className = 'card-cell';
      const img = new Image();
      img.alt = 'Flashcard';
      db.getBlob(c.front).then((b) => {
        if (!b) return;
        img.src = URL.createObjectURL(b);
        img.onload = () => URL.revokeObjectURL(img.src);
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'card-del';
      del.setAttribute('aria-label', 'Delete flashcard');
      del.innerHTML = '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>';
      del.addEventListener('click', async () => {
        closeDialog();
        if (await confirmDialog('Delete this flashcard?', 'It will be removed from your reviews.')) {
          await db.deleteCard(c);
          api.toast('Flashcard deleted');
        }
        openStudy();
      });
      cell.append(img, del);
      grid.append(cell);
    }
    fc.append(grid);
  }
  const how = document.createElement('p');
  how.className = 'menu-hint';
  how.textContent = 'To make a card: choose the lasso, circle a question, tap “Flashcard”, then circle the answer.';
  fc.append(how);

  // Tape
  const tp = document.createElement('section');
  tp.className = 'study-sec';
  const hiddenN = tapes.filter((t) => t.hidden).length;
  tp.innerHTML = `
    <div class="study-head">
      <div><h3>Study tape</h3><p>${tapes.length ? `${tapes.length} piece${tapes.length === 1 ? '' : 's'} · ${hiddenN} hidden` : 'Cover key words, then test yourself.'}</p></div>
    </div>`;
  const tpBtns = document.createElement('div');
  tpBtns.className = 'study-btns';
  const hideAll = document.createElement('button');
  hideAll.type = 'button';
  hideAll.className = 'btn ghost';
  hideAll.textContent = 'Hide all';
  hideAll.disabled = !tapes.length;
  hideAll.addEventListener('click', () => {
    closeDialog();
    setAllTape(true);
  });
  const showAll = document.createElement('button');
  showAll.type = 'button';
  showAll.className = 'btn ghost';
  showAll.textContent = 'Reveal all';
  showAll.disabled = !tapes.length;
  showAll.addEventListener('click', () => {
    closeDialog();
    setAllTape(false);
  });
  const useTape = document.createElement('button');
  useTape.type = 'button';
  useTape.className = 'btn ghost';
  useTape.textContent = 'Add tape';
  useTape.addEventListener('click', () => {
    closeDialog();
    api.setTool('tape');
  });
  tpBtns.append(hideAll, showAll, useTape);
  tp.append(tpBtns);

  body.append(fc, tp);
  await openDialog({ title: 'Study', body, actions: [{ label: 'Close', value: null }], wide: true });
}
