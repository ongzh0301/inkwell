// Problem log: keeps the last few errors, freezes and input recoveries on this
// device (never sent anywhere), so a problem that's hard to reproduce can be
// looked at afterwards in Note settings → Problem log.
//
// It also keeps a short "flight recorder" of the last seconds before the app
// was closed: how many pen/finger events reached the app and how often it drew.
// After a freeze that needed the app to be swiped away, that tells apart
//   - the app itself hanging (no clean exit),
//   - the screen no longer updating (touches arrive, nothing is drawn),
//   - the iPad no longer passing touches to the app (no touches at all).

const KEY = 'inkwell.log.v1';
const SESSION_KEY = 'inkwell.session.v1';
const CLOSES_KEY = 'inkwell.closes.v1';
const MAX = 40;
const STALL_MS = 1200; // the app didn't run for this long while open = a freeze
const WINDOW_S = 15;   // seconds of activity remembered for the close report

let entries = null;
let context = () => ({});

function readJSON(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null');
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(key, v) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage full: keep in memory only */
  }
}

function load() {
  if (!entries) {
    entries = readJSON(KEY, []);
    if (!Array.isArray(entries)) entries = [];
  }
  return entries;
}

function ctxText() {
  try {
    return Object.entries(context()).map(([k, v]) => `${k}=${v}`).join(' ');
  } catch {
    return '';
  }
}

/** Records one event. kind: 'error' | 'freeze' | 'recover' | 'save'. */
export function logEvent(kind, msg) {
  load();
  entries.push({ t: Date.now(), kind, msg: String(msg).slice(0, 300), ctx: ctxText() });
  if (entries.length > MAX) entries.splice(0, entries.length - MAX);
  writeJSON(KEY, entries);
}

export const readLog = () => load().slice().reverse();

/** The last few app closes, newest first, each with what happened just before. */
export const readCloses = () => readJSON(CLOSES_KEY, []).slice().reverse();

export function clearLog() {
  entries = [];
  writeJSON(KEY, entries);
  writeJSON(CLOSES_KEY, []);
}

// ---- Activity counters, one bucket per second

const buckets = []; // { s, pen, finger, frames }
let lastPenAt = 0, lastFingerAt = 0, lastFrameAt = 0;

function bucket() {
  const s = Math.floor(performance.now() / 1000);
  let b = buckets[buckets.length - 1];
  if (!b || b.s !== s) {
    b = { s, pen: 0, finger: 0, frames: 0 };
    buckets.push(b);
    while (buckets.length && buckets[0].s <= s - WINDOW_S) buckets.shift();
  }
  return b;
}

/** Called by the app whenever it draws (so a frozen screen can be told apart). */
export function noteFrame() {
  bucket().frames++;
  lastFrameAt = performance.now();
}

function summary() {
  const now = performance.now(), s = Math.floor(now / 1000);
  let pen = 0, finger = 0, frames = 0;
  for (const b of buckets) {
    if (b.s > s - WINDOW_S) {
      pen += b.pen;
      finger += b.finger;
      frames += b.frames;
    }
  }
  const ago = (t) => (t ? `${Math.round((now - t) / 1000)}s ago` : 'never');
  return `last ${WINDOW_S}s: pen events ${pen}, finger events ${finger}, screen updates ${frames} · last pen ${ago(lastPenAt)}, last finger ${ago(lastFingerAt)}, last update ${ago(lastFrameAt)}`;
}

function recordClose(kind, msg) {
  const list = readJSON(CLOSES_KEY, []);
  list.push({ t: Date.now(), kind, msg, ctx: ctxText() });
  writeJSON(CLOSES_KEY, list.slice(-6));
}

/**
 * Starts watching. getContext() describes what the app was doing (tool, page
 * size…); onError lets the app reset its input state after an unexpected error.
 */
export function initDiagnostics(getContext, onError) {
  context = getContext;

  // Did the last session end without the app going to the background normally?
  // That happens when it hung (or the iPad closed it for using too much memory).
  const prev = readJSON(SESSION_KEY, null);
  if (prev && !prev.clean) {
    logEvent('freeze', `Last time the app did not close normally: it hung, or the iPad closed it (memory). Before that, ${prev.summary || '?'}`);
  }

  const report = (msg) => {
    logEvent('error', msg);
    try {
      onError?.();
    } catch {
      /* keep going */
    }
  };
  window.addEventListener('error', (e) => report(`${e.message} @ ${(e.filename || '').split('/').pop()}:${e.lineno}`));
  window.addEventListener('unhandledrejection', (e) => report(`Promise: ${e.reason && (e.reason.message || e.reason)}`));

  // Count input that reaches the app (capture phase, before anything else).
  const onInput = (e) => {
    const b = bucket();
    if (e.pointerType === 'pen') {
      b.pen++;
      lastPenAt = performance.now();
    } else if (e.pointerType === 'touch') {
      b.finger++;
      lastFingerAt = performance.now();
    }
  };
  for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) window.addEventListener(t, onInput, { capture: true, passive: true });

  // Heartbeat: every second, note that the app is alive and what it's doing.
  // Freeze detector: if the timer comes back much later while on screen, the
  // app was stuck in between.
  const startedAt = Date.now();
  let last = performance.now();
  const beat = (clean) => writeJSON(SESSION_KEY, { start: startedAt, beat: Date.now(), clean, summary: summary() });
  setInterval(() => {
    const now = performance.now(), gap = now - last;
    last = now;
    if (document.visibilityState !== 'visible') return;
    if (gap > STALL_MS) logEvent('freeze', `app stuck for ${Math.round(gap - 1000)} ms`);
    beat(false);
  }, 1000);
  beat(false);

  const away = () => {
    if (document.visibilityState === 'hidden') {
      recordClose('close', summary());
      beat(true);
    } else {
      last = performance.now();
      beat(false);
    }
  };
  document.addEventListener('visibilitychange', away);
  window.addEventListener('pagehide', () => beat(true));
}
