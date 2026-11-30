// Optional full screen: hides the iPad's clock/battery strip.
// A web app can only go full screen from a tap, so when the setting is on the
// app goes full screen on your first tap after opening (or after coming back
// to it). If you leave full screen yourself, it stays off until the next launch.

import { settings, saveSettings } from './settings.js';

const root = document.documentElement;
let userLeft = false;

const current = () => document.fullscreenElement || document.webkitFullscreenElement || null;

export const canFullScreen = () => !!(root.requestFullscreen || root.webkitRequestFullscreen);

function enter() {
  if (current() || !canFullScreen()) return;
  try {
    const p = root.requestFullscreen ? root.requestFullscreen({ navigationUI: 'hide' }) : root.webkitRequestFullscreen();
    p?.catch?.(() => {});
  } catch {
    /* not allowed here */
  }
}

function exit() {
  if (!current()) return;
  try {
    const p = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
    p?.catch?.(() => {});
  } catch {
    /* already out */
  }
}

export function setFullScreen(on) {
  settings.fullScreen = on;
  saveSettings();
  userLeft = false;
  if (on) enter(); // the switch itself is a tap, so this is allowed
  else exit();
}

export function initFullScreen() {
  // The first tap (finger or pen) goes full screen when the setting is on.
  const onTap = () => {
    if (settings.fullScreen && !userLeft) enter();
  };
  document.addEventListener('pointerup', onTap, true);
  document.addEventListener('click', onTap, true);

  const onChange = () => {
    // Left full screen while the app is on screen = you chose to leave it.
    if (!current() && document.visibilityState === 'visible') userLeft = true;
    window.dispatchEvent(new Event('resize'));
  };
  document.addEventListener('fullscreenchange', onChange);
  document.addEventListener('webkitfullscreenchange', onChange);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') userLeft = false; // back in the app: next tap re-enters
  });
}
