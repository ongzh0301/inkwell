const dlg = () => document.getElementById('dialog');

let finishCurrent = null;

/**
 * Shows a modal. Resolves with the clicked action's value, or null if dismissed.
 * actions:  [{ label, value, kind: 'primary' | 'danger' | undefined }]
 * vertical: show actions as a full-width list (menus); a Cancel row is added.
 * wide:     a wider sheet
 */
export function openDialog({ title, body, actions = [], vertical = false, wide = false }) {
  const d = dlg();
  if (finishCurrent) finishCurrent(null);
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      finishCurrent = null;
      if (d.open) d.close();
      for (const cv of d.querySelectorAll('canvas')) cv.width = cv.height = 0; // free paper previews
      resolve(v);
    };
    finishCurrent = finish;
    d.classList.toggle('wide', wide);

    const box = document.createElement('div');
    box.className = 'dlg' + (vertical ? ' dlg-menu' : '');
    if (title) {
      const h = document.createElement('h2');
      h.textContent = title;
      box.append(h);
    }
    if (body) {
      if (typeof body === 'string') {
        const p = document.createElement('p');
        p.textContent = body;
        box.append(p);
      } else {
        box.append(body);
      }
    }
    const list = vertical ? [...actions, { label: 'Cancel', value: null, kind: 'cancel' }] : actions;
    if (list.length) {
      const bar = document.createElement('div');
      bar.className = vertical ? 'dlg-list' : 'dlg-actions';
      for (const a of list) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = vertical ? `menu-row ${a.kind || ''}` : 'btn ' + (a.kind || 'ghost');
        b.textContent = a.label;
        b.addEventListener('click', () => finish(typeof a.value === 'function' ? a.value() : a.value));
        bar.append(b);
      }
      box.append(bar);
    }
    d.replaceChildren(box);
    d.onclick = (e) => {
      if (e.target === d) finish(null);
    };
    d.oncancel = (e) => {
      e.preventDefault();
      finish(null);
    };
    d.showModal();
    const first = box.querySelector('input[type=text]');
    if (first) setTimeout(() => first.focus(), 50);
    else if (document.activeElement && box.contains(document.activeElement)) document.activeElement.blur();
  });
}

export function closeDialog(value = null) {
  if (finishCurrent) finishCurrent(value);
}

export async function promptDialog(title, value, okLabel = 'Save') {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'text-input';
  input.value = value || '';
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      closeDialog(input.value);
    }
  });
  const v = await openDialog({
    title,
    body: input,
    actions: [
      { label: 'Cancel', value: null },
      { label: okLabel, value: () => input.value, kind: 'primary' },
    ],
  });
  return v == null ? null : String(v).trim();
}

export function confirmDialog(title, message, okLabel = 'Delete') {
  return openDialog({
    title,
    body: message,
    actions: [
      { label: 'Cancel', value: false },
      { label: okLabel, value: true, kind: 'danger' },
    ],
  }).then((v) => v === true);
}

export function alertDialog(title, message) {
  return openDialog({ title, body: message, actions: [{ label: 'OK', value: true, kind: 'primary' }] });
}
