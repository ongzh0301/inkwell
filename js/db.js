// On-device storage (IndexedDB).
//   notebooks: { id, name, subjectId, paper, paperColor, pageIds, recordings: [{id, blob, created, duration, mime}], created, updated }
//   pages:     { id, notebookId, strokes, items, bm }
//   subjects:  { id, name, color, created }
//   cards:     { id, noteId, front, back, backText, created, due, ivl, ease, reps, lapses }
//   blobs:     { id, blob }   images, audio, flashcard pictures

const DB_NAME = 'inkwell';
const DB_VERSION = 2;
let dbPromise = null;

function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = () => {
        const db = r.result;
        const has = (n) => db.objectStoreNames.contains(n);
        if (!has('notebooks')) db.createObjectStore('notebooks', { keyPath: 'id' });
        if (!has('pages')) db.createObjectStore('pages', { keyPath: 'id' }).createIndex('notebookId', 'notebookId');
        if (!has('subjects')) db.createObjectStore('subjects', { keyPath: 'id' });
        if (!has('cards')) db.createObjectStore('cards', { keyPath: 'id' }).createIndex('noteId', 'noteId');
        if (!has('blobs')) db.createObjectStore('blobs', { keyPath: 'id' });
      };
      r.onsuccess = () => {
        const db = r.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        // iPad Safari sometimes drops the storage connection (e.g. after the app
        // was in the background): forget it so the next save opens a new one.
        db.onclose = () => {
          dbPromise = null;
        };
        resolve(db);
      };
      r.onerror = () => {
        dbPromise = null;
        reject(r.error);
      };
    });
  }
  return dbPromise;
}

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function store(name, mode = 'readonly') {
  try {
    return (await openDB()).transaction(name, mode).objectStore(name);
  } catch {
    // Connection lost ("database connection is closing"): reopen once.
    dbPromise = null;
    return (await openDB()).transaction(name, mode).objectStore(name);
  }
}

const getAll = async (name) => req((await store(name)).getAll());
const get = async (name, key) => req((await store(name)).get(key));
const put = async (name, v) => req((await store(name, 'readwrite')).put(v));
const del = async (name, key) => req((await store(name, 'readwrite')).delete(key));

function normNote(nb) {
  if (!nb) return nb;
  nb.pageIds = nb.pageIds || [];
  nb.recordings = nb.recordings || [];
  nb.paper = nb.paper || 'lined';
  nb.paperColor = nb.paperColor || 'white';
  nb.subjectId = nb.subjectId || null;
  return nb;
}

// ---- notes

export async function listNotebooks() {
  return (await getAll('notebooks')).map(normNote);
}

export async function getNotebook(id) {
  return normNote(await get('notebooks', id));
}

export function putNotebook(nb) {
  return put('notebooks', { ...nb, pageIds: [...nb.pageIds], recordings: [...(nb.recordings || [])] });
}

export async function deleteNotebook(id) {
  const db = await openDB();
  const tx = db.transaction(['notebooks', 'pages', 'cards'], 'readwrite');
  tx.objectStore('notebooks').delete(id);
  for (const name of ['pages', 'cards']) {
    const s = tx.objectStore(name);
    const index = name === 'pages' ? 'notebookId' : 'noteId';
    s.index(index).getAllKeys(id).onsuccess = (e) => {
      for (const k of e.target.result) s.delete(k);
    };
  }
  await done(tx);
  await gcBlobs();
}

// ---- pages

// Stroke points are stored packed (Float32Array): saving a full page then copies
// one block of memory per stroke instead of thousands of separate numbers, so a
// save never makes writing stutter. In the app they're plain arrays again.
const packed = new WeakMap(); // stroke -> stored copy (strokes never change once drawn)

function packStroke(s) {
  let c = packed.get(s);
  if (!c) {
    c = { ...s, pts: Float32Array.from(s.pts) };
    packed.set(s, c);
  }
  return c;
}

function unpackStroke(s) {
  if (!ArrayBuffer.isView(s.pts)) return s;
  const a = new Array(s.pts.length);
  for (let i = 0; i < a.length; i++) a[i] = Math.round(s.pts[i] * 1000) / 1000;
  return { ...s, pts: a };
}

function normPage(p) {
  p.strokes = Array.isArray(p.strokes) ? p.strokes.map(unpackStroke) : [];
  if (!Array.isArray(p.items)) p.items = [];
  p.bm = !!p.bm;
  return p;
}

export async function getPage(id) {
  const p = await get('pages', id);
  return p ? normPage(p) : p;
}

export function putPage(p) {
  return put('pages', { id: p.id, notebookId: p.notebookId, strokes: p.strokes.map(packStroke), items: p.items || [], bm: !!p.bm });
}

export const deletePage = (id) => del('pages', id);

/** Pages of a note, in note order. */
export async function getPages(nb) {
  const all = await req((await store('pages')).index('notebookId').getAll(nb.id));
  const byId = new Map(all.map((p) => [p.id, p]));
  const out = [];
  for (const id of nb.pageIds) {
    const p = byId.get(id);
    if (p) {
      out.push(p);
      byId.delete(id);
    }
  }
  for (const p of byId.values()) out.push(p); // orphans: keep rather than lose them
  return out.map(normPage);
}

// ---- subjects

export const listSubjects = () => getAll('subjects');
export const putSubject = (s) => put('subjects', s);
export const deleteSubject = (id) => del('subjects', id);

// ---- flashcards

export async function listCards(noteId) {
  if (!noteId) return getAll('cards');
  return req((await store('cards')).index('noteId').getAll(noteId));
}

export const putCard = (c) => put('cards', c);

export async function deleteCard(card) {
  await del('cards', card.id);
  if (card.front) await deleteBlob(card.front);
  if (card.back) await deleteBlob(card.back);
}

// ---- blobs

export async function getBlob(id) {
  const r = await get('blobs', id);
  return r ? r.blob : null;
}

export const putBlob = (id, blob) => put('blobs', { id, blob });
export const deleteBlob = (id) => del('blobs', id);

/** Deletes pictures/audio nothing refers to any more. */
export async function gcBlobs() {
  const used = new Set();
  for (const nb of await getAll('notebooks')) for (const r of nb.recordings || []) used.add(r.blob);
  for (const c of await getAll('cards')) {
    if (c.front) used.add(c.front);
    if (c.back) used.add(c.back);
  }
  for (const p of await getAll('pages')) for (const it of p.items || []) if (it.blob) used.add(it.blob);
  const keys = await req((await store('blobs')).getAllKeys());
  const s = await store('blobs', 'readwrite');
  for (const k of keys) if (!used.has(k)) s.delete(k);
}
