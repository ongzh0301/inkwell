export function uid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export const $ = (id) => document.getElementById(id);

/**
 * Frees the memory of every <canvas> inside `root` right away. Safari on iPad
 * has a tight budget for canvas memory and frees removed canvases late, which
 * slowly makes the app sluggish; shrinking them to 0×0 releases it immediately.
 */
export function freeCanvases(root) {
  if (!root) return;
  const list = root.tagName === 'CANVAS' ? [root] : root.querySelectorAll('canvas');
  for (const cv of list) {
    cv.width = 0;
    cv.height = 0;
  }
}

export function fmtDate(ts) {
  const d = new Date(ts), now = new Date();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `Today ${time}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Yesterday ${time}`;
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

export function safeFileName(name) {
  return (name || 'notebook').replace(/[\\/:*?"<>|]+/g, '-').trim().slice(0, 60) || 'notebook';
}

/** Opens the share sheet (iPad: "Save to Files") or falls back to a download. */
export async function shareOrDownload(blob, filename) {
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
