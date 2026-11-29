// Small floating panels anchored to a button (colour picker, size panel, sort menu).
// Closes when you tap anywhere else; that tap does nothing else.

let current = null;
let closedAt = -1;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function openPopover(anchor, content, { align = 'center', onClose } = {}) {
  closePopover();
  const el = document.createElement('div');
  el.className = 'popover';
  el.append(content);
  document.body.append(el);
  const place = () => {
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight;
    let x = align === 'end' ? r.right - w : align === 'start' ? r.left : r.left + r.width / 2 - w / 2;
    x = clamp(x, 8, window.innerWidth - w - 8);
    let y = r.bottom + 8;
    if (y + h > window.innerHeight - 8) y = Math.max(8, r.top - h - 8);
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
  };
  place();
  const onDown = (e) => {
    // If this panel was already closed (e.g. closed within the same tap it opened on),
    // remove the stray listener instead of swallowing the tap.
    if (!current || current.onDown !== onDown) {
      document.removeEventListener('pointerdown', onDown, true);
      return;
    }
    if (el.contains(e.target) || anchor.contains(e.target)) return;
    closedAt = e.timeStamp;
    closePopover();
  };
  setTimeout(() => document.addEventListener('pointerdown', onDown, true), 0);
  current = { el, anchor, onDown, onClose, place };
  requestAnimationFrame(() => el.classList.add('open'));
  return current;
}

export function closePopover() {
  if (!current) return;
  const c = current;
  current = null;
  document.removeEventListener('pointerdown', c.onDown, true);
  // Free preview canvases right away (Safari on iPad frees them late).
  for (const cv of c.el.querySelectorAll('canvas')) cv.width = cv.height = 0;
  c.el.remove();
  c.onClose?.();
}

/** True if this anchor's popover is open (tap the same button again to close it). */
export const isOpenFor = (anchor) => !!current && current.anchor === anchor;

/** True if this pointer event only closed a popover (so it shouldn't also draw). */
export const closedByThis = (e) => e.timeStamp === closedAt;
