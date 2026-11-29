// Audio recording synced to handwriting.
// While recording, every new stroke remembers the moment it was written.
// When a recording plays, strokes written later are faded and appear as the
// audio reaches them; tapping a stroke with a finger jumps the audio there.

import * as db from './db.js';
import { uid, $ } from './util.js';
import { openDialog, closeDialog, confirmDialog, alertDialog } from './dialog.js';
import { getGeom } from './ink.js';
import { st, api, markNbDirty, flush } from './core.js';

const SPEEDS = [1, 1.25, 1.5, 2];
let btnRec, recTime, btnList, bar;
let loopId = 0;
let lastFrame = 0;

const fmt = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(r).padStart(2, '0')}`;
};

export function initRecorder() {
  btnRec = $('btn-rec');
  recTime = $('rec-time');
  btnList = $('btn-recordings');
  bar = $('player');
  btnRec.addEventListener('click', () => (st.rec ? stopRecording() : startRecording()));
  btnList.addEventListener('click', openList);
  $('pl-play').addEventListener('click', togglePlay);
  $('pl-back').addEventListener('click', () => skip(-15));
  $('pl-fwd').addEventListener('click', () => skip(15));
  $('pl-speed').addEventListener('click', cycleSpeed);
  $('pl-close').addEventListener('click', unloadPlayer);
  $('pl-seek').addEventListener('input', (e) => {
    if (!st.play) return;
    const a = st.play.audio;
    a.currentTime = (Number(e.target.value) / 1000) * (st.play.duration / 1000);
    updateBar();
    api.requestRender();
  });
  api.trySeekAt = trySeekAt;
  const prev = api.onNoteOpened;
  api.onNoteOpened = () => {
    prev?.();
    updateButtons();
  };
}

function updateButtons() {
  const n = st.nb ? st.nb.recordings.length : 0;
  btnList.hidden = n === 0;
  $('rec-count').textContent = n > 1 ? String(n) : '';
  btnRec.classList.toggle('recording', !!st.rec);
  btnRec.setAttribute('aria-label', st.rec ? 'Stop recording' : 'Record audio');
  recTime.hidden = !st.rec;
}

function pickMime() {
  if (!window.MediaRecorder) return null;
  for (const m of ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm']) {
    if (MediaRecorder.isTypeSupported?.(m)) return m;
  }
  return '';
}

async function startRecording() {
  const mime = pickMime();
  if (mime === null || !navigator.mediaDevices?.getUserMedia) {
    alertDialog('Recording not available', 'This browser cannot record audio. On iPad, open Inkwell from its https:// link in Safari or from the home screen.');
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    alertDialog('Microphone blocked', 'Allow microphone access for Inkwell (Settings › Safari › Microphone) and try again.');
    return;
  }
  const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks = [];
  mr.ondataavailable = (e) => e.data && e.data.size && chunks.push(e.data);
  mr.start(1000);
  const rec = { id: uid(), start: Date.now(), mr, stream, chunks, mime: mr.mimeType || mime || 'audio/webm' };
  rec.timer = setInterval(() => (recTime.textContent = fmt(Date.now() - rec.start)), 500);
  recTime.textContent = '0:00';
  st.rec = rec;
  if (st.play) unloadPlayer();
  updateButtons();
  api.toast('Recording · your writing is synced to the audio');
}

export function stopRecording() {
  const rec = st.rec;
  if (!rec) return Promise.resolve();
  st.rec = null;
  clearInterval(rec.timer);
  updateButtons();
  return new Promise((resolve) => {
    rec.mr.onstop = async () => {
      rec.stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(rec.chunks, { type: rec.mime });
      const blobId = uid();
      try {
        await db.putBlob(blobId, blob);
        st.nb?.recordings.push({ id: rec.id, blob: blobId, created: rec.start, duration: Date.now() - rec.start, mime: rec.mime });
        markNbDirty();
        await flush();
        api.toast('Recording saved');
      } catch (err) {
        console.error(err);
        api.toast('Recording could not be saved');
      }
      updateButtons();
      resolve();
    };
    rec.mr.stop();
  });
}

// ---------------------------------------------------------------------------
// Player

async function load(r) {
  unloadPlayer();
  const blob = await db.getBlob(r.blob);
  if (!blob) return api.toast('Recording file is missing');
  const audio = new Audio();
  audio.src = URL.createObjectURL(blob);
  audio.preload = 'auto';
  st.play = { id: r.id, audio, duration: r.duration, rec: r };
  audio.playbackRate = 1;
  audio.addEventListener('timeupdate', updateBar);
  audio.addEventListener('play', () => {
    updateBar();
    startLoop();
  });
  audio.addEventListener('pause', () => {
    updateBar();
    api.requestRender();
  });
  audio.addEventListener('ended', updateBar);
  audio.addEventListener('loadedmetadata', () => {
    if (Number.isFinite(audio.duration) && audio.duration > 0) st.play.duration = audio.duration * 1000;
    updateBar();
  });
  $('pl-title').textContent = recTitle(r);
  $('pl-speed').textContent = '1×';
  bar.hidden = false;
  updateBar();
  audio.play().catch(() => {});
  api.toast('Tap your writing with a finger to jump there');
}

export function unloadPlayer() {
  const p = st.play;
  if (!p) return;
  st.play = null;
  p.audio.pause();
  URL.revokeObjectURL(p.audio.src);
  cancelAnimationFrame(loopId);
  bar.hidden = true;
  api.requestRender?.();
}

function startLoop() {
  cancelAnimationFrame(loopId);
  const step = (t) => {
    if (!st.play || st.play.audio.paused) return;
    if (t - lastFrame > 66) {
      lastFrame = t;
      api.requestRender();
    }
    loopId = requestAnimationFrame(step);
  };
  loopId = requestAnimationFrame(step);
}

function togglePlay() {
  const a = st.play?.audio;
  if (!a) return;
  if (a.paused) a.play().catch(() => {});
  else a.pause();
}

function skip(sec) {
  const a = st.play?.audio;
  if (!a) return;
  a.currentTime = Math.max(0, a.currentTime + sec);
  updateBar();
  api.requestRender();
}

function cycleSpeed() {
  const a = st.play?.audio;
  if (!a) return;
  const i = (SPEEDS.indexOf(a.playbackRate) + 1) % SPEEDS.length;
  a.playbackRate = SPEEDS[i];
  $('pl-speed').textContent = `${SPEEDS[i]}×`;
}

function updateBar() {
  const p = st.play;
  if (!p) return;
  const cur = p.audio.currentTime * 1000;
  $('pl-time').textContent = `${fmt(cur)} / ${fmt(p.duration)}`;
  $('pl-seek').value = String(Math.round((cur / Math.max(1, p.duration)) * 1000));
  $('pl-play').classList.toggle('playing', !p.audio.paused);
  $('pl-play').setAttribute('aria-label', p.audio.paused ? 'Play' : 'Pause');
}

function trySeekAt(pi, x, y) {
  const p = st.play;
  if (!p) return false;
  const page = st.pages[pi];
  const r = 14 / st.cam.z;
  let best = null, bestD = Infinity;
  for (const s of page.strokes) {
    if (s.rec !== p.id) continue;
    const sm = getGeom(s).samples;
    for (let k = 0; k < sm.length; k += 3) {
      const d = Math.hypot(sm[k] - x, sm[k + 1] - y) - sm[k + 2];
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
  }
  if (!best || bestD > r) return false;
  p.audio.currentTime = Math.max(0, best.t / 1000 - 1.5);
  p.audio.play().catch(() => {});
  updateBar();
  api.requestRender();
  return true;
}

// ---------------------------------------------------------------------------
// Recordings list

function recTitle(r) {
  const d = new Date(r.created);
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

async function openList() {
  const recs = st.nb?.recordings || [];
  const body = document.createElement('div');
  body.className = 'rec-list';
  recs.forEach((r, i) => {
    const row = document.createElement('div');
    row.className = 'rec-row';
    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'rec-main';
    play.innerHTML = `<span class="rec-icon"><svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z"/></svg></span><span class="rec-text"><span class="rec-name">Recording ${i + 1}</span><small>${recTitle(r)} · ${fmt(r.duration)}</small></span>`;
    play.addEventListener('click', () => {
      closeDialog();
      load(r);
    });
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn small danger-icon';
    del.setAttribute('aria-label', 'Delete recording');
    del.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V4.8h4V7M7 7l.8 12.2h8.4L17 7"/></svg>';
    del.addEventListener('click', async () => {
      closeDialog();
      const ok = await confirmDialog('Delete recording?', 'The audio will be deleted. Your writing stays.');
      if (!ok) return;
      if (st.play?.id === r.id) unloadPlayer();
      st.nb.recordings = st.nb.recordings.filter((x) => x.id !== r.id);
      markNbDirty();
      await flush();
      await db.deleteBlob(r.blob);
      updateButtons();
    });
    row.append(play, del);
    body.append(row);
  });
  const hint = document.createElement('p');
  hint.className = 'menu-hint';
  hint.textContent = 'While a recording plays, writing appears as it was written. Tap a line with your finger to hear what was said then.';
  body.append(hint);
  await openDialog({ title: 'Recordings', body, actions: [{ label: 'Close', value: null }] });
}
