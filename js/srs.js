// Spaced repetition (a simplified SM-2, like Anki).
// Ratings: 0 = Again, 1 = Hard, 2 = Good, 3 = Easy.

const MIN = 60e3;
const DAY = 864e5;

export function newCardFields() {
  return { due: Date.now(), ivl: 0, ease: 2.5, reps: 0, lapses: 0 };
}

function nextInterval(card, rating) {
  if (rating === 0) return 0;
  const reps = card.reps || 0, ivl = card.ivl || 0, ease = card.ease || 2.5;
  if (reps === 0) return [0, 1, 1, 4][rating];
  if (reps === 1) return [0, 2, 3, 6][rating];
  if (rating === 1) return Math.max(ivl + 1, Math.round(ivl * 1.2));
  if (rating === 2) return Math.max(ivl + 1, Math.round(ivl * ease));
  return Math.max(ivl + 2, Math.round(ivl * ease * 1.3));
}

/** Updates the card in place after a rating. */
export function schedule(card, rating) {
  const now = Date.now();
  const ivl = nextInterval(card, rating);
  card.ease = card.ease || 2.5;
  if (rating === 0) {
    card.reps = 0;
    card.ivl = 0;
    card.lapses = (card.lapses || 0) + 1;
    card.ease = Math.max(1.3, card.ease - 0.2);
    card.due = now + MIN;
  } else {
    if (rating === 1) card.ease = Math.max(1.3, card.ease - 0.15);
    if (rating === 3) card.ease += 0.15;
    card.reps = (card.reps || 0) + 1;
    card.ivl = ivl;
    card.due = now + ivl * DAY;
  }
  return card;
}

/** Short label for when the card would come back, e.g. "1m", "3d", "2w". */
export function intervalLabel(card, rating) {
  const d = nextInterval(card, rating);
  if (d === 0) return '1m';
  if (d < 14) return `${d}d`;
  if (d < 60) return `${Math.round(d / 7)}w`;
  if (d < 365) return `${Math.round(d / 30)}mo`;
  return `${(d / 365).toFixed(1)}y`;
}

export const isDue = (c) => (c.due || 0) <= Date.now();
