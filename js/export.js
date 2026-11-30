import * as db from './db.js';
import { PAGE_W, PAGE_H, PAPERS, PAPER_COLORS } from './paper.js';
import { drawPage } from './render.js';
import { loadImages } from './items.js';
import { uid, safeFileName, shareOrDownload, $ } from './util.js';

const today = () => new Date().toISOString().slice(0, 10);

const blobToDataURL = (b) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });

const dataURLToBlob = (u) => fetch(u).then((r) => r.blob());

/** Saves notes (with pictures, audio and flashcards) as one .json backup file. */
export async function exportNotebooks(nbs) {
  const subjects = new Map((await db.listSubjects()).map((s) => [s.id, s]));
  const blobs = {};
  const keep = async (id) => {
    if (!id || blobs[id]) return;
    const b = await db.getBlob(id);
    if (b) blobs[id] = await blobToDataURL(b);
  };
  const notebooks = [];
  for (const nb of nbs) {
    const pages = await db.getPages(nb);
    for (const p of pages) for (const it of p.items) if (it.type === 'image') await keep(it.blob);
    for (const r of nb.recordings) await keep(r.blob);
    const cards = await db.listCards(nb.id);
    for (const c of cards) {
      await keep(c.front);
      await keep(c.back);
    }
    const subj = nb.subjectId ? subjects.get(nb.subjectId) : null;
    notebooks.push({
      name: nb.name,
      subject: subj ? { name: subj.name, color: subj.color } : null,
      paper: nb.paper,
      paperColor: nb.paperColor,
      created: nb.created,
      updated: nb.updated,
      recordings: nb.recordings,
      pages: pages.map((p) => ({ strokes: p.strokes, items: p.items, bm: p.bm })),
      cards: cards.map(({ id, noteId, ...rest }) => rest),
    });
  }
  const out = { app: 'inkwell', version: 2, exported: Date.now(), notebooks, blobs };
  const base = nbs.length === 1 ? safeFileName(nbs[0].name) : 'inkwell-backup';
  const blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
  await shareOrDownload(blob, `${base}-${today()}.json`);
}

const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
const color = (c, d) => (/^#[0-9a-f]{6}$/i.test(c) ? c : d);

function cleanStrokes(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const s of list) {
    if (!s || !Array.isArray(s.pts) || s.pts.length < 3) continue;
    const pts = s.pts.map(Number);
    if (pts.some((v) => !Number.isFinite(v))) continue;
    const stroke = { id: uid(), tool: s.tool === 'hl' ? 'hl' : 'pen', color: color(s.color, '#1d1d22'), size: num(s.size, 2.4) || 2.4, pts };
    if (s.np) stroke.np = 1;
    if (['fine', 'brush', 'pencil'].includes(s.style)) stroke.style = s.style;
    if (Number.isFinite(s.alpha) && s.alpha > 0 && s.alpha < 1) stroke.alpha = s.alpha;
    if (Number.isFinite(s.sm) && s.sm >= 0 && s.sm < 1) stroke.sm = s.sm;
    if (s.rec) {
      stroke.rec = String(s.rec);
      stroke.t = num(s.t);
    }
    out.push(stroke);
  }
  return out;
}

/** Imports a backup file as new notes. Returns how many were added. */
export async function importBackup(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new Error('This file could not be read as a backup.');
  }
  if (!data || data.app !== 'inkwell' || !Array.isArray(data.notebooks)) {
    throw new Error("This file isn't an Inkwell backup.");
  }
  const blobs = data.blobs || {};
  const blobMap = new Map();
  const mapBlob = async (old) => {
    if (!old || typeof blobs[old] !== 'string') return null;
    if (!blobMap.has(old)) {
      const id = uid();
      await db.putBlob(id, await dataURLToBlob(blobs[old]));
      blobMap.set(old, id);
    }
    return blobMap.get(old);
  };
  const subjects = await db.listSubjects();
  const papers = PAPERS.map((p) => p.id), paperColors = PAPER_COLORS.map((p) => p.id);

  for (const n of data.notebooks) {
    const nbId = uid();
    let subjectId = null;
    if (n.subject && n.subject.name) {
      let s = subjects.find((x) => x.name === n.subject.name);
      if (!s) {
        s = { id: uid(), name: String(n.subject.name).slice(0, 80), color: color(n.subject.color, '#2457d6'), created: Date.now() };
        subjects.push(s);
        await db.putSubject(s);
      }
      subjectId = s.id;
    }
    const pageIds = [];
    for (const p of n.pages || []) {
      const items = [];
      for (const it of Array.isArray(p.items) ? p.items : []) {
        if (!it || !['text', 'image', 'tape'].includes(it.type)) continue;
        const base = { id: uid(), type: it.type, x: num(it.x), y: num(it.y), w: Math.max(1, num(it.w, 100)) };
        if (num(it.rot)) base.rot = num(it.rot);
        if (it.type === 'text') items.push({ ...base, text: String(it.text || ''), size: num(it.size, 18), color: color(it.color, '#1d1d22') });
        else if (it.type === 'tape') items.push({ ...base, h: num(it.h, 20), color: color(it.color, '#f2b33d'), hidden: !!it.hidden });
        else {
          const blob = await mapBlob(it.blob);
          const extra = it.trace ? { trace: true, fade: Math.min(0.9, Math.max(0.1, num(it.fade, 0.35))), traceHidden: !!it.traceHidden } : {};
          if (blob) items.push({ ...base, h: num(it.h, 100), blob, ...extra });
        }
      }
      const id = uid();
      pageIds.push(id);
      await db.putPage({ id, notebookId: nbId, strokes: cleanStrokes(p.strokes), items, bm: !!p.bm });
    }
    if (!pageIds.length) {
      const id = uid();
      pageIds.push(id);
      await db.putPage({ id, notebookId: nbId, strokes: [], items: [] });
    }
    const recordings = [];
    for (const r of Array.isArray(n.recordings) ? n.recordings : []) {
      const blob = await mapBlob(r.blob);
      if (blob) recordings.push({ id: String(r.id), blob, created: num(r.created, Date.now()), duration: num(r.duration), mime: String(r.mime || '') });
    }
    for (const c of Array.isArray(n.cards) ? n.cards : []) {
      const front = await mapBlob(c.front);
      if (!front) continue;
      await db.putCard({
        id: uid(), noteId: nbId, front, back: await mapBlob(c.back), backText: String(c.backText || ''),
        created: num(c.created, Date.now()), due: num(c.due, Date.now()), ivl: num(c.ivl), ease: num(c.ease, 2.5),
        reps: num(c.reps), lapses: num(c.lapses),
      });
    }
    await db.putNotebook({
      id: nbId,
      name: String(n.name || 'Imported note').slice(0, 120),
      subjectId,
      paper: papers.includes(n.paper) ? n.paper : 'lined',
      paperColor: paperColors.includes(n.paperColor) ? n.paperColor : 'white',
      pageIds,
      recordings,
      created: num(n.created, Date.now()),
      updated: Date.now(),
    });
  }
  return data.notebooks.length;
}

/** Renders every page to an image and opens the print sheet (iPad: share -> Save to Files as PDF). */
export async function printNotebook(nb, pages) {
  const root = $('print-root');
  for (const img of root.querySelectorAll('img')) URL.revokeObjectURL(img.src);
  root.replaceChildren();
  let list = pages;
  while (list.length > 1 && !list[list.length - 1].strokes.length && !list[list.length - 1].items.length) list = list.slice(0, -1);
  await loadImages(list.flatMap((p) => p.items));
  const scale = 2;
  for (const page of list) {
    const cv = document.createElement('canvas');
    cv.width = PAGE_W * scale;
    cv.height = PAGE_H * scale;
    const ctx = cv.getContext('2d');
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    drawPage(ctx, page, nb, scale, null, { noTape: true, noTrace: true, dark: false });
    const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
    cv.width = cv.height = 0; // free canvas memory on iOS
    const img = new Image();
    img.src = URL.createObjectURL(blob);
    try {
      await img.decode();
    } catch {
      /* print anyway */
    }
    root.append(img);
  }
  const prevTitle = document.title;
  document.title = nb.name;
  window.addEventListener('afterprint', () => (document.title = prevTitle), { once: true });
  window.print();
}
