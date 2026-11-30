// Pen-first helpers: favourites dock, press-and-hold tool wheel, previous-tool
// switching and scribble detection.
//
// Apple Pencil double-tap/squeeze are not available to web apps, so these
// give the same "switch tools without reaching for the toolbar" feel.

import { settings, saveSettings } from './settings.js';
import { inkColor } from './theme.js';
import { openPopover, closePopover } from './popover.js';
import { st, api } from './core.js';
import { $ } from './util.js';

const TOOL_NAMES = { hand: 'Hand', pen: 'Pen', pencil: 'Pencil', hl: 'Highlighter', eraser: 'Eraser', lasso: 'Lasso', text: 'Text', tape: 'Tape' };
const WHEEL_TOOLS = ['pen', 'pencil', 'hl', 'eraser', 'lasso', 'text', 'tape', 'hand'];
const MAX_FAVS = 8;

let dock, wheel;

export function initPen() {
  dock = $('fav-dock');
  wheel = $('tool-wheel');
  dock.addEventListener('pointerdown', onDockDown);
  // After a drag, swallow the click so dropping the dock doesn't also pick a pen.
  dock.addEventListener('click', (e) => {
    if (dock._suppressClick) {
      e.stopPropagation();
      e.preventDefault();
    }
  }, true);
  dock.addEventListener('contextmenu', (e) => e.preventDefault());
  renderFavs();
}

const toolIcon = (t) => document.querySelector(`#editor .tool[data-tool="${t}"] svg`)?.outerHTML || '';

// ---------------------------------------------------------------------------
// Previous tool

export function swapToPrevious() {
  const prev = settings.prevTool && settings.prevTool !== settings.tool ? settings.prevTool : settings.tool === 'eraser' ? 'pen' : 'eraser';
  api.setTool(prev);
  api.toast(TOOL_NAMES[prev]);
}

// ---------------------------------------------------------------------------
// Favourites

function sameFav(f) {
  if (settings.tool !== f.tool) return false;
  const t = settings.tools[f.tool];
  if (t.color !== f.color || Math.abs(t.size - f.size) > 0.05) return false;
  if (f.tool === 'pen') return (t.style || 'pen') === (f.style || 'pen') && (t.alpha ?? 1) === (f.alpha ?? 1);
  if (f.tool === 'pencil') return (t.alpha ?? 1) === (f.alpha ?? 1);
  return true;
}

function applyFavourite(f) {
  const t = settings.tools[f.tool];
  t.color = f.color;
  t.size = f.size;
  if (f.tool === 'pen') {
    t.style = f.style || 'pen';
    t.alpha = f.alpha ?? 1;
  }
  if (f.tool === 'pencil') t.alpha = f.alpha ?? 1;
  saveSettings();
  api.setTool(f.tool);
}

function currentAsFav() {
  const tool = settings.tool;
  if (tool !== 'pen' && tool !== 'pencil' && tool !== 'hl') return null;
  const t = settings.tools[tool];
  const f = { tool, color: t.color, size: t.size };
  if (tool === 'pen') Object.assign(f, { style: t.style || 'pen', alpha: t.alpha ?? 1 });
  if (tool === 'pencil') f.alpha = t.alpha ?? 1;
  return f;
}

function favButton(f, small = false) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'fav' + (f.tool === 'hl' ? ' hl' : f.tool === 'pencil' ? ' pencil' : '') + (small ? ' small' : '') + (sameFav(f) ? ' on' : '');
  b.style.setProperty('--c', inkColor(f.color));
  const dot = Math.round(Math.min(18, f.tool === 'hl' ? 14 : 5 + f.size * 2.2));
  b.style.setProperty('--d', `${dot}px`);
  b.setAttribute('aria-label', `${TOOL_NAMES[f.tool]} ${f.color} size ${f.size}`);
  b.title = `${TOOL_NAMES[f.tool]} · ${f.size}`;
  return b;
}

const GRIP_SVG = '<svg viewBox="0 0 24 24"><circle cx="9" cy="7" r="1.4"/><circle cx="15" cy="7" r="1.4"/><circle cx="9" cy="12" r="1.4"/><circle cx="15" cy="12" r="1.4"/><circle cx="9" cy="17" r="1.4"/><circle cx="15" cy="17" r="1.4"/></svg>';

const EDGE = 12; // gap between the dock and the side of the page area
let holdTimer = 0; // long-press on a favourite (cancelled when the dock is dragged)

/** Puts the dock on its side (left/right) at its saved height. animate = glide there. */
export function placeDock(animate = false) {
  if (!dock || dock.hidden) return;
  const area = dock.parentElement;
  const W = area.clientWidth, H = area.clientHeight;
  if (!W || !H) return;
  const w = dock.offsetWidth, h = dock.offsetHeight;
  const edge = settings.favCollapsed ? 0 : EDGE;
  const x = settings.favPos === 'right' ? W - edge - w / 2 : edge + w / 2;
  const y = Math.max(h / 2 + 10, Math.min(H - h / 2 - 10, settings.favY * H));
  dock.classList.toggle('snapping', animate);
  dock.style.left = `${x}px`;
  dock.style.top = `${y}px`;
}

/**
 * Drag the dock anywhere (by its grip or any part of it) and let go: it is
 * "thrown" in the direction you flicked and glides to the nearest side, the way
 * the macOS dock snaps to an edge. A short tap still works as a normal tap.
 */
function onDockDown(e) {
  if (e.button > 0) return;
  const area = dock.parentElement.getBoundingClientRect();
  const r0 = dock.getBoundingClientRect();
  const cx0 = r0.left + r0.width / 2 - area.left, cy0 = r0.top + r0.height / 2 - area.top;
  const sx = e.clientX, sy = e.clientY;
  const trail = [];
  let dragging = false;

  const move = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    const dx = ev.clientX - sx, dy = ev.clientY - sy;
    if (!dragging && Math.hypot(dx, dy) > 8) {
      dragging = true;
      clearTimeout(holdTimer);
      dock._suppressClick = true;
      dock.classList.remove('snapping');
      dock.classList.add('dragging');
    }
    if (!dragging) return;
    ev.preventDefault();
    dock.style.left = `${cx0 + dx}px`;
    dock.style.top = `${cy0 + dy}px`;
    trail.push({ x: ev.clientX, y: ev.clientY, t: ev.timeStamp });
    while (trail.length > 2 && ev.timeStamp - trail[0].t > 100) trail.shift();
  };
  const up = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    if (!dragging) return;
    dock.classList.remove('dragging');
    // Throw: carry on a little in the flick direction, then snap to the nearer side.
    let vx = 0, vy = 0;
    if (trail.length > 1) {
      const a = trail[0], b = trail[trail.length - 1], dt = Math.max(1, b.t - a.t);
      vx = (b.x - a.x) / dt;
      vy = (b.y - a.y) / dt;
    }
    const px = cx0 + (ev.clientX - sx) + vx * 220;
    const py = cy0 + (ev.clientY - sy) + vy * 220;
    settings.favPos = px < area.width / 2 ? 'left' : 'right';
    settings.favY = Math.min(1, Math.max(0, py / area.height));
    saveSettings();
    dock.classList.toggle('left', settings.favPos === 'left');
    dock.classList.toggle('right', settings.favPos === 'right');
    placeDock(true);
    setTimeout(() => (dock._suppressClick = false), 50);
  };
  window.addEventListener('pointermove', move, { passive: false });
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

function setCollapsed(v) {
  settings.favCollapsed = v;
  saveSettings();
  renderFavs();
}

export function renderFavs() {
  if (!dock) return;
  dock.className = `fav-dock stage-ui ${settings.favPos}${settings.favCollapsed ? ' collapsed' : ''}`;
  dock.hidden = settings.favHidden;
  dock.replaceChildren();

  if (settings.favCollapsed) {
    // A small tab on the edge: tap to open the dock again.
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'fav-tab';
    tab.setAttribute('aria-label', 'Show favourite pens');
    tab.title = 'Show favourites';
    for (const f of settings.favorites.slice(0, 4)) {
      const d = document.createElement('span');
      d.style.background = inkColor(f.color);
      tab.append(d);
    }
    tab.addEventListener('click', () => setCollapsed(false));
    dock.append(tab);
    requestAnimationFrame(placeDock);
    return;
  }

  const grip = document.createElement('button');
  grip.type = 'button';
  grip.className = 'fav-grip';
  grip.setAttribute('aria-label', 'Drag to move the favourites dock');
  grip.title = 'Drag or flick to move';
  grip.innerHTML = GRIP_SVG;
  dock.append(grip);

  settings.favorites.forEach((f, i) => {
    const b = favButton(f);
    b.addEventListener('click', () => {
      if (b._held) return;
      applyFavourite(f);
    });
    // Press and hold (or right-click) a favourite to update or remove it.
    b.addEventListener('pointerdown', () => {
      b._held = false;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => {
        b._held = true;
        favMenu(b, i);
      }, 500);
    });
    const cancel = () => clearTimeout(holdTimer);
    b.addEventListener('pointerup', cancel);
    b.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      cancel();
      favMenu(b, i);
    });
    dock.append(b);
  });
  if (settings.favorites.length < MAX_FAVS) {
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'fav add';
    add.setAttribute('aria-label', 'Save current pen as a favourite');
    add.title = 'Save current pen';
    add.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 6v12M6 12h12"/></svg>';
    add.addEventListener('click', () => {
      const f = currentAsFav();
      if (!f) return api.toast('Choose a pen or highlighter first');
      if (settings.favorites.some((x) => x.tool === f.tool && x.color === f.color && x.size === f.size && x.style === f.style)) {
        return api.toast('Already a favourite');
      }
      settings.favorites.push(f);
      saveSettings();
      renderFavs();
      api.toast('Saved to favourites');
    });
    dock.append(add);
  }

  const hide = document.createElement('button');
  hide.type = 'button';
  hide.className = 'fav-collapse';
  hide.setAttribute('aria-label', 'Tuck the favourites dock away');
  hide.title = 'Hide';
  hide.innerHTML = '<svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>';
  hide.addEventListener('click', () => setCollapsed(true));
  dock.append(hide);
  requestAnimationFrame(placeDock);
}

function favMenu(anchor, i) {
  const box = document.createElement('div');
  box.className = 'pop pop-list';
  const item = (label, fn, danger) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pop-item' + (danger ? ' danger' : '');
    b.textContent = label;
    b.addEventListener('click', () => {
      closePopover();
      fn();
    });
    box.append(b);
  };
  const cur = currentAsFav();
  if (cur) {
    item('Replace with current pen', () => {
      settings.favorites[i] = cur;
      saveSettings();
      renderFavs();
    });
  }
  if (i > 0) {
    item('Move up', () => {
      const [f] = settings.favorites.splice(i, 1);
      settings.favorites.splice(i - 1, 0, f);
      saveSettings();
      renderFavs();
    });
  }
  item('Remove', () => {
    settings.favorites.splice(i, 1);
    saveSettings();
    renderFavs();
  }, true);
  openPopover(anchor, box, { align: settings.favPos === 'right' ? 'end' : 'start' });
}

// ---------------------------------------------------------------------------
// Tool wheel: opens under the pen. Tap an item, or keep the pen down, slide
// onto an item and lift.

export const isWheelOpen = () => !!st.wheel;

export function openWheel(x, y, pointerId = null) {
  closePopover();
  wheel.replaceChildren();
  const R = 76;
  const ring = document.createElement('div');
  ring.className = 'tw-ring';
  WHEEL_TOOLS.forEach((t, i) => {
    const a = -Math.PI / 2 + (i / WHEEL_TOOLS.length) * Math.PI * 2;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tw-item' + (settings.tool === t ? ' on' : '');
    b.dataset.wheel = `tool:${t}`;
    b.style.transform = `translate(${Math.cos(a) * R}px, ${Math.sin(a) * R}px)`;
    b.innerHTML = toolIcon(t);
    b.setAttribute('aria-label', TOOL_NAMES[t]);
    b.title = TOOL_NAMES[t];
    ring.append(b);
  });
  const prev = settings.prevTool && settings.prevTool !== settings.tool ? settings.prevTool : settings.tool === 'eraser' ? 'pen' : 'eraser';
  const center = document.createElement('button');
  center.type = 'button';
  center.className = 'tw-center';
  center.dataset.wheel = `tool:${prev}`;
  center.innerHTML = `${toolIcon(prev)}<span>Back</span>`;
  center.setAttribute('aria-label', `Previous tool: ${TOOL_NAMES[prev]}`);
  ring.append(center);
  wheel.append(ring);

  if (settings.favorites.length) {
    const row = document.createElement('div');
    row.className = 'tw-favs';
    settings.favorites.forEach((f, i) => {
      const b = favButton(f, true);
      b.dataset.wheel = `fav:${i}`;
      row.append(b);
    });
    wheel.append(row);
  }

  wheel.addEventListener('click', onWheelClick);
  wheel.hidden = false;
  // Keep the whole wheel inside the page area.
  const pad = 118;
  const cx = Math.max(pad, Math.min(st.w - pad, x));
  const cy = Math.max(pad, Math.min(st.h - pad - (settings.favorites.length ? 56 : 0), y));
  wheel.style.transform = `translate(${cx}px, ${cy}px)`;
  st.wheel = { pointerId, x, y, dragged: false, hot: null };
  requestAnimationFrame(() => wheel.classList.add('open'));
}

export function closeWheel() {
  if (!st.wheel) return;
  st.wheel = null;
  wheel.classList.remove('open');
  wheel.hidden = true;
  wheel.removeEventListener('click', onWheelClick);
}

function choose(key) {
  closeWheel();
  if (!key) return;
  const [kind, v] = key.split(':');
  if (kind === 'tool') {
    if (v !== settings.tool) {
      api.setTool(v);
      api.toast(TOOL_NAMES[v]);
    }
  } else if (kind === 'fav') {
    const f = settings.favorites[Number(v)];
    if (f) applyFavourite(f);
  }
}

function onWheelClick(e) {
  const b = e.target.closest('[data-wheel]');
  if (b) choose(b.dataset.wheel);
}

function itemAt(clientX, clientY) {
  const el = document.elementFromPoint(clientX, clientY);
  return el && el.closest ? el.closest('#tool-wheel [data-wheel]') : null;
}

/** Pen still down after the wheel opened: highlight what's under it. */
export function wheelMove(e) {
  const w = st.wheel;
  if (!w) return;
  const lx = e.clientX - st.left, ly = e.clientY - st.top;
  if (Math.hypot(lx - w.x, ly - w.y) > 12) w.dragged = true;
  const item = itemAt(e.clientX, e.clientY);
  if (item !== w.hot) {
    w.hot?.classList.remove('hot');
    item?.classList.add('hot');
    w.hot = item;
  }
}

/** Pen lifted: if it slid onto an item, choose it; otherwise leave the wheel open for a tap. */
export function wheelUp(e) {
  const w = st.wheel;
  if (!w) return;
  w.pointerId = null;
  if (!w.dragged) return;
  const item = itemAt(e.clientX, e.clientY);
  if (item) choose(item.dataset.wheel);
  else closeWheel();
}

// ---------------------------------------------------------------------------
// Scribble detection ("scratch out" gesture)

/** True if raw points [x,y,p,...] look like a back-and-forth scribble. */
export function isScribble(flat) {
  const n = flat.length / 3;
  if (n < 12) return false;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, L = 0;
  for (let i = 0; i < flat.length; i += 3) {
    x0 = Math.min(x0, flat[i]);
    x1 = Math.max(x1, flat[i]);
    y0 = Math.min(y0, flat[i + 1]);
    y1 = Math.max(y1, flat[i + 1]);
    if (i) L += Math.hypot(flat[i] - flat[i - 3], flat[i + 1] - flat[i - 2]);
  }
  const w = x1 - x0, h = y1 - y0, major = Math.max(w, h);
  if (major < 14 || major > 500 || L < 2.6 * major) return false;
  const k = w >= h ? 0 : 1; // count reversals along the longer side
  let dir = 0, last = flat[k], rev = 0;
  for (let i = 3; i < flat.length; i += 3) {
    const d = flat[i + k] - last;
    if (Math.abs(d) < Math.max(3, major * 0.08)) continue;
    const s = Math.sign(d);
    if (dir && s !== dir) rev++;
    dir = s;
    last = flat[i + k];
  }
  return rev >= 4;
}
