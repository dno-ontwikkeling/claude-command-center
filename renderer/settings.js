'use strict';

import { els } from './dom.js';
import { agents, readLocalJson } from './state.js';
import { beep, SOUNDS } from './sound.js';
import { confirmDialog } from './modals.js';
import { TERM_DARK, TERM_LIGHT } from './term-palettes.mjs';

// ---------------------------------------------------------------------------
// Terminal look — Departure Hall palettes (renderer/term-palettes.mjs), bar
// cursor, Cascadia Mono by default.
// ---------------------------------------------------------------------------

// Terminal palette follows the app chrome theme.
function termTheme() {
  return settings.theme === 'light' ? TERM_LIGHT : TERM_DARK;
}

const DEFAULT_SETTINGS = {
  theme: null, // resolved from OS on first run
  fontSize: 12,
  fontFamily: 'Cascadia Mono, Consolas, monospace',
  cursorStyle: 'bar',
  cursorBlink: true,
  scrollback: 9001,
  copyOnSelect: true,
  bypass: true,
  notifications: true,
  sound: true,
  alwaysSound: false,
  soundType: 'beep',
  volume: 0.5,
};

function loadSettings() {
  return { ...DEFAULT_SETTINGS, ...readLocalJson('settings', {}) };
}

export const settings = loadSettings();

function saveSettings() {
  localStorage.setItem('settings', JSON.stringify(settings));
}

export function termOpts() {
  return {
    theme: termTheme(),
    fontFamily: settings.fontFamily,
    fontSize: settings.fontSize,
    cursorStyle: settings.cursorStyle,
    cursorBlink: settings.cursorBlink,
    scrollback: settings.scrollback,
    // Claude Code's dim text (tool calls, hints) is drawn faint on top of the
    // palette; xterm lifts any cell below this ratio against its background.
    minimumContrastRatio: 4.5,
  };
}

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------

function applyTheme(theme) {
  settings.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  saveSettings();
  // Retint every live terminal to match the new chrome theme.
  const t = termTheme();
  for (const a of agents.values()) a.term.options.theme = t;
}

export function initTheme() {
  const prefersLight = window.matchMedia('(prefers-color-scheme: light)').matches;
  applyTheme(settings.theme || (prefersLight ? 'light' : 'dark'));
}

els.themeBtn.addEventListener('click', () => {
  applyTheme(settings.theme === 'dark' ? 'light' : 'dark');
  els.setTheme.value = settings.theme;
});

// ---------------------------------------------------------------------------
// Settings modal
// ---------------------------------------------------------------------------

function applyTermSettings() {
  for (const a of agents.values()) {
    a.term.options.fontSize = settings.fontSize;
    a.term.options.fontFamily = settings.fontFamily;
    a.term.options.cursorStyle = settings.cursorStyle;
    a.term.options.cursorBlink = settings.cursorBlink;
    a.term.options.scrollback = settings.scrollback;
    a.refit();
  }
}

// Populate the sound picker from the shared preset map (single source of truth).
els.setSoundType.innerHTML = Object.entries(SOUNDS)
  .map(([id, def]) => `<option value="${id}">${def.label}</option>`)
  .join('');

// Tabbed panels: clicking a tab shows its matching panel, hides the rest.
const setTabs = [...document.querySelectorAll('.set-tab')];
const setPanels = [...document.querySelectorAll('.set-panel')];
function selectTab(name) {
  for (const t of setTabs) t.classList.toggle('is-active', t.dataset.tab === name);
  for (const p of setPanels) p.classList.toggle('is-active', p.dataset.panel === name);
}
for (const t of setTabs) t.addEventListener('click', () => selectTab(t.dataset.tab));

function openSettings() {
  selectTab('general'); // always open on the first tab
  els.setTheme.value = settings.theme;
  els.setFontSize.value = settings.fontSize;
  els.setFontFamily.value = settings.fontFamily;
  els.setCursor.value = settings.cursorStyle;
  els.setBlink.checked = settings.cursorBlink;
  els.setScrollback.value = settings.scrollback;
  els.setCopySelect.checked = settings.copyOnSelect;
  els.setBypass.checked = settings.bypass;
  els.setNotifications.checked = settings.notifications;
  els.setSound.checked = settings.sound;
  els.setAlwaysSound.checked = settings.alwaysSound;
  els.setSoundType.value = settings.soundType;
  els.setVolume.value = Math.round(settings.volume * 100);
  refreshRoots();
  els.overlay.hidden = false;
}

// ---- default roots (stored in main, paths.json) ----------------------------
// Each row: the current path (or "Not set"), Choose… and Clear, and the
// rejection message inline. A rejected value leaves the stored root as it was.
const rootRows = {
  worktreeRoot: { val: els.setWtRoot, pick: els.setWtRootPick, clear: els.setWtRootClear, err: els.setWtRootErr },
  workspaceRoot: { val: els.setWsRoot, pick: els.setWsRootPick, clear: els.setWsRootClear, err: els.setWsRootErr },
};

function renderRoots(cfg, failedKey) {
  for (const [key, row] of Object.entries(rootRows)) {
    const value = cfg[key] || '';
    row.val.textContent = value || 'Not set';
    row.val.classList.toggle('is-unset', !value);
    row.val.title = value;
    row.clear.disabled = !value;
    const msg = key === failedKey ? cfg.error || '' : '';
    row.err.textContent = msg;
    row.err.hidden = !msg;
  }
}

async function refreshRoots() {
  renderRoots(await window.api.getPathsConfig());
}

async function setRoot(key, value) {
  renderRoots(await window.api.setPathsConfig({ [key]: value }), key);
}

for (const [key, row] of Object.entries(rootRows)) {
  row.pick.addEventListener('click', async () => {
    const res = await window.api.pickPathRoot(/** @type {'worktreeRoot' | 'workspaceRoot'} */ (key));
    if (res.canceled || !res.path) return;
    await setRoot(key, res.path);
  });
  row.clear.addEventListener('click', () => setRoot(key, ''));
}

function closeSettings() {
  els.overlay.hidden = true;
}

els.settingsBtn.addEventListener('click', openSettings);
els.settingsClose.addEventListener('click', closeSettings);
els.overlay.addEventListener('click', (e) => {
  if (e.target === els.overlay) closeSettings();
});

els.setTheme.addEventListener('change', () => applyTheme(els.setTheme.value));
els.setFontSize.addEventListener('change', () => {
  settings.fontSize = Number(els.setFontSize.value);
  saveSettings();
  applyTermSettings();
});
els.setFontFamily.addEventListener('change', () => {
  settings.fontFamily = els.setFontFamily.value;
  saveSettings();
  applyTermSettings();
});
els.setCursor.addEventListener('change', () => {
  settings.cursorStyle = els.setCursor.value;
  saveSettings();
  applyTermSettings();
});
els.setBlink.addEventListener('change', () => {
  settings.cursorBlink = els.setBlink.checked;
  saveSettings();
  applyTermSettings();
});
els.setScrollback.addEventListener('change', () => {
  settings.scrollback = Number(els.setScrollback.value);
  saveSettings();
  applyTermSettings();
});
els.setCopySelect.addEventListener('change', () => {
  settings.copyOnSelect = els.setCopySelect.checked;
  saveSettings();
});
els.setBypass.addEventListener('change', () => {
  settings.bypass = els.setBypass.checked;
  saveSettings();
});
els.setNotifications.addEventListener('change', () => {
  settings.notifications = els.setNotifications.checked;
  saveSettings();
});
els.setSound.addEventListener('change', () => {
  settings.sound = els.setSound.checked;
  saveSettings();
});
els.setAlwaysSound.addEventListener('change', () => {
  settings.alwaysSound = els.setAlwaysSound.checked;
  saveSettings();
});
els.setSoundType.addEventListener('change', () => {
  settings.soundType = els.setSoundType.value;
  saveSettings();
  beep('done', settings.soundType, settings.volume); // preview on change
});
els.setVolume.addEventListener('input', () => {
  settings.volume = Number(els.setVolume.value) / 100; // live update while dragging
});
els.setVolume.addEventListener('change', () => {
  settings.volume = Number(els.setVolume.value) / 100;
  saveSettings(); // persist once the drag ends, not on every tick
  beep('done', settings.soundType, settings.volume); // preview once the drag ends
});
els.setSoundTest.addEventListener('click', () => {
  beep('needs-input', settings.soundType, settings.volume);
});
