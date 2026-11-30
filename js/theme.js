// Light / Dark / Auto appearance.
// In dark mode pages turn dark too, and near-black ink is shown as near-white
// (the saved colour doesn't change, so PDFs and flashcards stay normal).

import { settings, saveSettings } from './settings.js';

const mq = window.matchMedia('(prefers-color-scheme: dark)');
let dark = false;

export const isDark = () => dark;

export function applyTheme() {
  dark = settings.theme === 'dark' || (settings.theme === 'auto' && mq.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#18181b' : '#f7f6f3');
  window.dispatchEvent(new Event('themechange'));
}

export function setTheme(t) {
  settings.theme = t;
  saveSettings();
  applyTheme();
}

mq.addEventListener?.('change', () => settings.theme === 'auto' && applyTheme());

/*
 * Sun/moon dark-mode switch.
 * From Uiverse.io by Madflows - https://uiverse.io/Madflows/fresh-fireant-15
 * MIT License, Copyright (c) Madflows (Folarin Lawal)
 * Adapted: smaller, sun when off (light mode), crescent moon when on (dark mode).
 * Styles: .theme-switch in css/app.css.
 */
export function createThemeSwitch() {
  const label = document.createElement('label');
  label.className = 'theme-switch';
  label.title = 'Theme: light or dark';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.className = 'theme-switch-input';
  input.setAttribute('aria-label', 'Dark theme');
  const slider = document.createElement('span');
  slider.className = 'theme-switch-slider';
  label.append(input, slider);
  const sync = () => {
    // Switches in closed menus stop listening, so they don't pile up.
    if (label.isConnected) label._shown = true;
    else if (label._shown) {
      window.removeEventListener('themechange', sync);
      return;
    }
    input.checked = dark;
    label.classList.toggle('auto', settings.theme === 'auto');
  };
  input.addEventListener('change', () => setTheme(input.checked ? 'dark' : 'light'));
  window.addEventListener('themechange', sync);
  sync();
  return label;
}

const cache = new Map();
const hex2 = (v) => Math.round(v).toString(16).padStart(2, '0');

/**
 * The colour to show ink/text in, for the current (or given) appearance.
 * In dark mode greys swap lightness (black shows near-white, white shows
 * near-black); real colours stay as they are.
 */
export function inkColor(c, d = dark) {
  if (!d || typeof c !== 'string' || c[0] !== '#' || c.length !== 7) return c;
  let v = cache.get(c);
  if (!v) {
    const n = parseInt(c.slice(1), 16);
    const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    const neutral = Math.max(...rgb) - Math.min(...rgb) < 28;
    v = neutral ? '#' + rgb.map((x) => hex2(18 + (255 - x) * 0.92)).join('') : c;
    cache.set(c, v);
  }
  return v;
}
