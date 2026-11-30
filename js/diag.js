// Problem log: keeps the last few errors, freezes and input recoveries on this
// device (never sent anywhere), so a problem that's hard to reproduce can be
// looked at afterwards in Note settings → Problem log.

const KEY = 'inkwell.log.v1';
const MAX = 40;
const STALL_MS = 1200; // the app didn't run for this long while open = a freeze

let entries = null;
let context = () => ({});

function load() {
  if (entries) return entries;
  try {
    entries = JSON.parse(localStorage.getItem(KEY) || '[]');
    if (!Array.isArray(entries)) entries = [];
  } catch {
    entries = [];
  }
  return entries;
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(entries));
  } catch {
    /* storage full: keep in memory only */
  }
}

/** Records one event. kind: 'error' | 'freeze' | 'recover' | 'save'. */
export function logEvent(kind, msg) {
  load();
  let ctx = '';
  try {
    ctx = Object.entries(context()).map(([k, v]) => `${k}=${v}`).join(' ');
  } catch {
    /* context unavailable */
  }
  entries.push({ t: Date.now(), kind, msg: String(msg).slice(0, 300), ctx });
  if (entries.length > MAX) entries.splice(0, entries.length - MAX);
  save();
}

export const readLog = () => load().slice().reverse();

export function clearLog() {
  entries = [];
  save();
}

/**
 * Starts watching. getContext() describes what the app was doing (tool, page
 * size…); onError lets the app reset its input state after an unexpected error.
 */
export function initDiagnostics(getContext, onError) {
  context = getContext;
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

  // Freeze detector: a timer that should tick every 500 ms. If it comes back
  // much later while the app is on screen, the app was stuck in between.
  let last = performance.now();
  setInterval(() => {
    const now = performance.now(), gap = now - last;
    last = now;
    if (gap > STALL_MS && document.visibilityState === 'visible') logEvent('freeze', `app stuck for ${Math.round(gap - 500)} ms`);
  }, 500);
  document.addEventListener('visibilitychange', () => {
    last = performance.now();
  });
}
