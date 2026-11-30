import { initLibrary, showLibrary } from './library.js';
import { initEditor, openNotebook } from './editor.js';
import { $ } from './util.js';
import { gcBlobs } from './db.js';
import { applyTheme } from './theme.js';
import { initFullScreen } from './fullscreen.js';

applyTheme();
initFullScreen();

const lib = $('library');
const ed = $('editor');

function showLib() {
  ed.hidden = true;
  lib.hidden = false;
  showLibrary();
}

async function openNb(id) {
  lib.hidden = true;
  ed.hidden = false;
  await openNotebook(id);
}

initEditor({ onClose: showLib });
initLibrary({ onOpen: openNb });
showLib();

// Stop Safari from zooming the whole app with a pinch.
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault());

// Tidy up unused pictures/audio a little after start-up.
setTimeout(() => gcBlobs().catch(() => {}), 4000);

// Ask the browser not to clear our storage when space runs low.
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// Offline support. Service workers only run over HTTPS or on localhost.
const local = ['localhost', '127.0.0.1'].includes(location.hostname);
if ('serviceWorker' in navigator && (location.protocol === 'https:' || local)) {
  navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Offline mode unavailable', err));
}
