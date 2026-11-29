// Flashcard review session (full screen). Used from a note and from the library.

import * as db from './db.js';
import { schedule, intervalLabel } from './srs.js';
import { $ } from './util.js';

const RATINGS = [
  { label: 'Again', cls: 'again', key: '1' },
  { label: 'Hard', cls: 'hard', key: '2' },
  { label: 'Good', cls: 'good', key: '3' },
  { label: 'Easy', cls: 'easy', key: '4' },
];

/** Runs a review over `cards`. Resolves when the person closes it. */
export function startReview(cards, title, { practice = false } = {}) {
  const root = $('review');
  const urls = [];
  const blobUrl = async (id) => {
    if (!id) return null;
    const b = await db.getBlob(id);
    if (!b) return null;
    const u = URL.createObjectURL(b);
    urls.push(u);
    return u;
  };

  const queue = cards.slice();
  const total = queue.length;
  let reviewed = 0;
  let current = null;
  let revealed = false;

  root.innerHTML = `
    <div class="rv-top">
      <button type="button" class="icon-btn" data-close aria-label="Close review">
        <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
      <div class="rv-title"></div>
      <div class="rv-count"></div>
    </div>
    <div class="rv-progress"><span></span></div>
    <div class="rv-stage">
      <div class="rv-card">
        <div class="rv-side rv-front"></div>
        <div class="rv-divider" hidden></div>
        <div class="rv-side rv-back" hidden></div>
      </div>
    </div>
    <div class="rv-actions"></div>`;
  root.querySelector('.rv-title').textContent = title;
  root.hidden = false;

  const front = root.querySelector('.rv-front');
  const back = root.querySelector('.rv-back');
  const divider = root.querySelector('.rv-divider');
  const actions = root.querySelector('.rv-actions');
  const count = root.querySelector('.rv-count');
  const bar = root.querySelector('.rv-progress span');

  const fill = async (el, blobId, text) => {
    el.replaceChildren();
    const url = await blobUrl(blobId);
    if (url) {
      const img = new Image();
      img.src = url;
      img.alt = '';
      el.append(img);
    }
    if (text) {
      const p = document.createElement('p');
      p.className = 'rv-text';
      p.textContent = text;
      el.append(p);
    }
  };

  return new Promise((resolve) => {
    const finish = () => {
      document.removeEventListener('keydown', onKey);
      root.hidden = true;
      root.replaceChildren();
      urls.forEach((u) => URL.revokeObjectURL(u));
      resolve(reviewed);
    };

    const showDone = () => {
      current = null;
      bar.style.width = '100%';
      count.textContent = '';
      root.querySelector('.rv-card').innerHTML = `
        <div class="rv-done">
          <div class="rv-done-mark">✓</div>
          <h2>All done</h2>
          <p>You reviewed ${reviewed} card${reviewed === 1 ? '' : 's'}. Cards come back when they are due, so a few minutes a day is enough.</p>
        </div>`;
      actions.innerHTML = '<button type="button" class="btn primary big" data-close>Done</button>';
      actions.querySelector('[data-close]').addEventListener('click', finish);
    };

    const next = async () => {
      current = queue.shift();
      if (!current) return showDone();
      revealed = false;
      count.textContent = `${queue.length + 1} left`;
      bar.style.width = `${Math.round(((total - queue.length - 1) / Math.max(1, total)) * 100)}%`;
      back.hidden = true;
      divider.hidden = true;
      await fill(front, current.front, '');
      await fill(back, current.back, current.backText);
      actions.innerHTML = '<button type="button" class="btn primary big" data-show>Show answer <kbd>Space</kbd></button>';
      actions.querySelector('[data-show]').addEventListener('click', reveal);
    };

    const reveal = () => {
      if (!current || revealed) return;
      revealed = true;
      back.hidden = false;
      divider.hidden = false;
      actions.replaceChildren();
      RATINGS.forEach((r, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `rate ${r.cls}`;
        b.innerHTML = `<span>${r.label}</span><small>${practice ? 'practice' : intervalLabel(current, i)}</small>`;
        b.addEventListener('click', () => rate(i));
        actions.append(b);
      });
    };

    const rate = async (i) => {
      if (!current || !revealed) return;
      const card = current;
      reviewed++;
      if (i === 0) queue.splice(Math.min(queue.length, 3), 0, card); // see it again soon
      current = null;
      // Practice runs (cards not due yet) don't change when cards come back.
      if (!practice) {
        schedule(card, i);
        await db.putCard(card);
      }
      next();
    };

    const onKey = (e) => {
      if (e.key === 'Escape') finish();
      else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        reveal();
      } else if (revealed && '1234'.includes(e.key)) rate(Number(e.key) - 1);
    };
    document.addEventListener('keydown', onKey);
    root.querySelector('[data-close]').addEventListener('click', finish);

    if (!queue.length) showDone();
    else next();
  });
}
