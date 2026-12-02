'use strict';

import { els } from './dom.js';
import { state, agents, dormant, onAgentsChanged } from './state.js';
import { openMenu, confirmDialog } from './modals.js';
import { ICONS } from './icons.mjs';
import { groupDocs, filterDocs, docsSignature, buildFrame, newestDoc, docLabel, archiveKey } from './docs-view.mjs';
import { openFoldersDialog } from './docs-folders.js';

// ---------------------------------------------------------------------------
// Docs panel — the docs in the active agent's configured folders (the workflow
// features under .workflow/ unless the project says otherwise), rendered in a sandboxed iframe
// on the stage's right edge. Opens only on a user click; polls once a second
// while open so edits show up live. The ⋮ menu archives, restores, opens (in
// VS Code or the browser), reveals or trashes the shown doc and edits the
// folder list. This module must
// not import stage.js (stage.js calls syncDocsPanel from updateStageBar).
// ---------------------------------------------------------------------------

const WIDTH_KEY = 'docsWidth';
const MIN_W = 280;
const MAX_W = 900;
const POLL_MS = 1000;
const THEME_TOKENS = ['--bg', '--fg', '--muted', '--border', '--elevated', '--select', '--add', '--del'];

const root = document.documentElement;
const remembered = new Map(); // cwd -> rel of the doc last shown there (in memory only)

let open = false;
let cwd = null; // folder the panel currently shows
let dir = null; // project/workspace root of that agent: it owns the folder config
let list = []; // DocEntry[] for cwd
let folders = []; // configured folders for cwd's project, in display order (from docs:list)
let exts = []; // configured file types for cwd's project (from docs:list)
let sig = ''; // listSig of the last docs:list result
let currentRel = null; // doc shown in the frame
let currentStamp = ''; // `${mtimeMs}|${size}` of the shown doc when it was read
let lastHtml = null; // body html last put into the frame
let listReq = 0; // guards stale listDocs results
let docReq = 0; // guards stale readDoc results
let timer = null;
let busy = false; // a doc action is in flight: the poll waits and the menu's moves are disabled
const expanded = new Set(); // folders whose Archived group is open (for cwd, this session)

function activeAgent() {
  return (state.activeId && agents.get(state.activeId)) || null;
}

function dashboardShown() {
  return els.stage.classList.contains('show-dash');
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function baseName(rel) {
  return rel.slice(rel.lastIndexOf('/') + 1);
}

function age(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function clampWidth(w) {
  return Math.min(MAX_W, Math.max(MIN_W, w));
}

function refitAll() {
  for (const a of agents.values()) a.refit();
}

// ---------------------------------------------------------------------------
// Frame
// ---------------------------------------------------------------------------

function themeTokens() {
  const cs = getComputedStyle(root);
  const tokens = {};
  for (const name of THEME_TOKENS) tokens[name] = cs.getPropertyValue(name).trim();
  return tokens;
}

// The sandbox has no allow-same-origin, so the iframe's scroll position is not
// readable: a re-render resets scroll, and we only re-render when the html differs.
function renderFrame(html, force = false) {
  if (!force && html === lastHtml) return;
  lastHtml = html;
  els.docsFrame.srcdoc = buildFrame(html, themeTokens());
}

function showEmpty(isEmpty) {
  els.docsEmpty.hidden = !isEmpty;
  els.docsFrame.hidden = isEmpty;
  if (isEmpty) {
    els.docsPickerLabel.textContent = 'No documents';
    currentRel = null;
    currentStamp = '';
    lastHtml = null;
  }
}

async function showDoc(rel) {
  const c = cwd;
  const id = ++docReq;
  const entry = list.find((d) => d.rel === rel);
  currentRel = rel;
  currentStamp = entry ? `${entry.mtimeMs}|${entry.size}` : '';
  remembered.set(c, rel);
  if (entry?.archived) expanded.add(archiveKey(entry)); // keep the shown doc visible in the picker
  els.docsPickerLabel.textContent = entry ? docLabel(entry) : baseName(rel);
  renderPicker();
  let res;
  try {
    res = await window.api.readDoc(c, dir, rel);
  } catch (err) {
    res = { ok: false, error: err && err.message ? err.message : 'Could not read the document.' };
  }
  if (id !== docReq || c !== cwd || !open) return; // switched doc, folder or closed meanwhile
  const html = res && res.ok ? res.html : `<p>${esc((res && res.error) || 'Could not read the document.')}</p>`;
  renderFrame(html);
}

/** The doc to show for the current list: the remembered one if it still exists, else the newest. */
function pickDefault() {
  const mem = remembered.get(cwd);
  if (mem && list.some((d) => d.rel === mem)) return mem;
  const newest = newestDoc(list) || list[0] || null; // only archived docs left: still show one
  return newest ? newest.rel : null;
}

const EMPTY_LIST = { folders: [], exts: [], docs: [] };

const isDocList = (res) =>
  !!res && Array.isArray(res.folders) && Array.isArray(res.exts) && Array.isArray(res.docs);

// Changes when a doc changes or when the folder / file type config itself changes.
const listSig = (res) => `${res.folders.join('|')}\n${res.exts.join('|')}\n${docsSignature(res.docs)}`;

function applyList(res) {
  folders = res.folders;
  exts = res.exts;
  list = res.docs;
  sig = listSig(res);
  renderPicker();
}

// ---------------------------------------------------------------------------
// Picker
// ---------------------------------------------------------------------------

// An Archived group heading doubles as its collapse toggle.
function archivedToggle(g, open) {
  const head = document.createElement('li');
  head.className = 'docs-group docs-group-toggle';
  head.tabIndex = -1;
  head.dataset.folder = g.folder;
  head.setAttribute('aria-expanded', String(open));
  head.innerHTML = open ? ICONS.chevronDown : ICONS.chevronRight; // trusted literal
  const label = document.createElement('span');
  label.textContent = `${g.label} (${g.docs.length})`;
  head.append(label);
  return head;
}

function renderPicker() {
  const filtering = els.docsFilter.value.trim() !== '';
  const groups = groupDocs(filterDocs(list, els.docsFilter.value), folders);
  const items = [];
  for (const g of groups) {
    // Archived groups start collapsed; a filter search opens them all.
    const open = !g.archived || filtering || expanded.has(g.folder);
    if (g.archived) {
      items.push(archivedToggle(g, open));
      if (!open) continue;
    } else {
      const head = document.createElement('li');
      head.setAttribute('role', 'presentation');
      head.className = 'docs-group';
      head.textContent = g.label;
      items.push(head);
    }
    for (const d of g.docs) {
      const li = document.createElement('li');
      li.setAttribute('role', 'option');
      li.tabIndex = -1;
      li.dataset.rel = d.rel;
      if (d.archived) li.classList.add('docs-archived');
      li.setAttribute('aria-selected', String(d.rel === currentRel));
      const name = document.createElement('span');
      name.className = 'docs-name';
      name.textContent = g.archived ? docLabel(d) : baseName(d.rel); // archived features share one section: name the feature
      const when = document.createElement('span');
      when.className = 'docs-age';
      when.textContent = age(d.mtimeMs);
      li.append(name, when);
      items.push(li);
    }
  }
  els.docsList.replaceChildren(...items);
}

function popupOpen() {
  return !els.docsPopup.hidden;
}

function openPopup() {
  els.docsPopup.hidden = false;
  els.docsPicker.setAttribute('aria-expanded', 'true');
  els.docsFilter.value = '';
  renderPicker();
  els.docsFilter.focus();
}

function closePopup() {
  els.docsPopup.hidden = true;
  els.docsPicker.setAttribute('aria-expanded', 'false');
}

// Keyboard stops in the list: docs and the Archived toggles.
function options() {
  return [...els.docsList.querySelectorAll('[role="option"], .docs-group-toggle')];
}

function toggleArchived(folder) {
  if (expanded.has(folder)) expanded.delete(folder);
  else expanded.add(folder);
  renderPicker();
  els.docsList.querySelector(`.docs-group-toggle[data-folder="${CSS.escape(folder)}"]`)?.focus();
}

function selectOption(li) {
  if (li.classList.contains('docs-group-toggle')) {
    toggleArchived(li.dataset.folder);
    return;
  }
  closePopup();
  els.docsPicker.focus();
  if (li.dataset.rel !== currentRel) showDoc(li.dataset.rel);
}

els.docsPicker.addEventListener('click', () => {
  if (popupOpen()) closePopup();
  else openPopup();
});

els.docsFilter.addEventListener('input', renderPicker);

els.docsPopup.addEventListener('keydown', (e) => {
  const opts = options();
  const idx = opts.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (opts.length) opts[Math.min(opts.length - 1, idx + 1)].focus();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (idx > 0) opts[idx - 1].focus();
    else els.docsFilter.focus();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const target = idx >= 0 ? opts[idx] : opts[0];
    if (target) selectOption(target);
  }
});

els.docsList.addEventListener('click', (e) => {
  const li = e.target instanceof Element ? e.target.closest('[role="option"], .docs-group-toggle') : null;
  if (li) selectOption(li);
});

document.addEventListener('mousedown', (e) => {
  if (!popupOpen()) return;
  if (els.docsPopup.contains(e.target) || els.docsPicker.contains(e.target)) return;
  closePopup();
});

// Esc closes the picker first, then the panel. Only while focus is inside the
// panel, so Esc in the terminal still reaches the agent.
els.docsPanel.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  if (popupOpen()) {
    closePopup();
    els.docsPicker.focus();
  } else {
    setOpen(false);
    activeAgent()?.term.focus();
  }
});

// ---------------------------------------------------------------------------
// Loading and polling
// ---------------------------------------------------------------------------

/** (Re)load the list for the current folder and show the remembered or newest doc. */
async function loadFolder() {
  const c = cwd;
  const id = ++listReq;
  ++docReq;
  list = [];
  sig = '';
  currentRel = null;
  currentStamp = '';
  lastHtml = null;
  els.docsFilter.value = '';
  closePopup();
  renderPicker();
  els.docsPickerLabel.textContent = '';
  let next;
  try {
    next = await window.api.listDocs(c, dir);
  } catch {
    next = EMPTY_LIST;
  }
  if (id !== listReq || c !== cwd || !open) return;
  applyList(isDocList(next) ? next : EMPTY_LIST);
  const rel = pickDefault();
  if (rel === null) {
    showEmpty(true);
    return;
  }
  showEmpty(false);
  showDoc(rel);
}

async function poll() {
  if (busy || !open || document.visibilityState !== 'visible' || !activeAgent()) return;
  const c = cwd;
  const id = ++listReq;
  let next;
  try {
    next = await window.api.listDocs(c, dir);
  } catch {
    return;
  }
  if (id !== listReq || c !== cwd || !open || !isDocList(next)) return;
  if (listSig(next) === sig) return;
  applyList(next);
  const entry = currentRel === null ? null : list.find((d) => d.rel === currentRel);
  if (!entry) {
    const rel = pickDefault();
    if (rel === null) {
      showEmpty(true);
      return;
    }
    showEmpty(false);
    showDoc(rel);
  } else if (`${entry.mtimeMs}|${entry.size}` !== currentStamp) {
    showDoc(entry.rel);
  }
}

// ---------------------------------------------------------------------------
// Actions — the ⋮ menu acts on the shown doc
// ---------------------------------------------------------------------------

function currentEntry() {
  return currentRel === null ? null : list.find((d) => d.rel === currentRel) || null;
}

async function runAction(action) {
  const a = activeAgent();
  if (busy || !currentRel || !a) return;
  busy = true;
  ++listReq; // drop a poll result that started before the move
  const c = cwd;
  const rel = currentRel;
  let res;
  try {
    res = await window.api.docAction({ cwd: c, dir, rel, action });
  } catch (err) {
    res = { ok: false, error: err && err.message ? err.message : 'The action failed.' };
  } finally {
    busy = false;
  }
  if (c !== cwd || !open) return; // switched agent or closed meanwhile
  if (!res || !res.ok) {
    await confirmDialog('Docs', (res && res.error) || 'The action failed.', { alert: true });
    loadFolder(); // the file may have vanished: show what is there now
    return;
  }
  if (action === 'open' || action === 'reveal' || action === 'browser') return; // nothing moved
  if (res.rel) remembered.set(c, res.rel); // archive/restore: follow the doc
  else remembered.delete(c); // trash: fall back to the newest doc
  loadFolder();
}

async function confirmTrash() {
  if (!currentRel) return;
  const entry = currentEntry();
  const ok = await confirmDialog(
    'Move to Recycle Bin',
    `Move ${entry ? docLabel(entry) : baseName(currentRel)} to the Recycle Bin? You can restore it from there.`,
    { okLabel: 'Move to Recycle Bin', danger: true }
  );
  if (ok) runAction('trash');
}

function editFolders() {
  const a = activeAgent();
  if (!a) return;
  openFoldersDialog(a, { folders, exts }, () => {
    if (open && a.cwd === cwd) loadFolder();
  });
}

els.docsActions.addEventListener('click', (e) => {
  e.stopPropagation(); // the document click listener in modals.js would close the menu at once
  closePopup();
  const d = currentEntry();
  const noMove = !d || busy;
  openMenu(els.docsActions, [
    d && d.archived
      ? { label: 'Restore', icon: ICONS.refresh, disabled: noMove, action: () => runAction('restore') }
      : { label: 'Archive', icon: ICONS.archive, disabled: noMove, action: () => runAction('archive') },
    { label: 'Open in VS Code', icon: ICONS.pencil, disabled: !d, action: () => runAction('open') },
    { label: 'Open in browser', icon: ICONS.external, disabled: !d, action: () => runAction('browser') },
    { label: 'Show in Explorer', icon: ICONS.folder, disabled: !d, action: () => runAction('reveal') },
    { label: 'Folders and file types…', icon: ICONS.gear, action: editFolders },
    { label: 'Move to Recycle Bin', icon: ICONS.trash, danger: true, disabled: noMove, action: confirmTrash },
  ]);
});

els.docsEmptyFolders.addEventListener('click', editFolders);

// Forget the remembered doc of any folder no live or sleeping agent uses any
// more (project or workspace forgotten, worktree deleted, agent forgotten).
onAgentsChanged(() => {
  const inUse = new Set([...agents.values(), ...dormant.values()].map((a) => a.cwd));
  for (const c of remembered.keys()) if (!inUse.has(c)) remembered.delete(c);
});

// ---------------------------------------------------------------------------
// Open / close
// ---------------------------------------------------------------------------

/** Keeps show-docs, the hidden attributes and the poll timer in sync. */
function applyOpen() {
  els.stage.classList.toggle('show-docs', open);
  els.docsPanel.hidden = !open;
  els.docsResizer.hidden = !open;
  els.sbDocs.classList.toggle('on', open);
  els.sbDocs.setAttribute('aria-pressed', String(open));
  if (open && !timer) timer = setInterval(poll, POLL_MS);
  else if (!open && timer) {
    clearInterval(timer);
    timer = null;
  }
  if (!open) {
    closePopup();
    ++listReq;
    ++docReq;
  }
  requestAnimationFrame(refitAll); // the terminal column changed width
}

function setOpen(next) {
  if (open === next) return;
  open = next;
  applyOpen();
  if (open) {
    const a = activeAgent();
    cwd = a.cwd;
    dir = a.dir;
    expanded.clear();
    loadFolder();
  } else {
    cwd = null;
    dir = null;
  }
}

els.sbDocs.addEventListener('click', () => {
  if (open) {
    setOpen(false);
    return;
  }
  if (!activeAgent() || dashboardShown()) return;
  setOpen(true);
});

els.docsClose.addEventListener('click', () => {
  setOpen(false);
  activeAgent()?.term.focus();
});

/** Called from updateStageBar (every activate) and when the dashboard toggles. */
export function syncDocsPanel() {
  if (!open) return;
  const a = activeAgent();
  if (!a || dashboardShown()) {
    setOpen(false);
    return;
  }
  if (a.cwd !== cwd) {
    cwd = a.cwd;
    dir = a.dir;
    expanded.clear();
    loadFolder();
  }
}

const NOT_IN_FOLDERS =
  "This project's Docs folders don't include this feature's document. Add Workflow features " +
  '(.workflow/*) and the .md file type under Folders… to open feature docs.';

/**
 * Open the panel on one doc of the active agent (the stage bar's Feature
 * segment). When the folder config does not list `rel` it says so and leaves
 * the panel as it was: no other doc is shown in its place.
 * @param {string} rel
 */
export async function openDocAt(rel) {
  const a = activeAgent();
  if (!a || !rel || dashboardShown()) return;
  const c = a.cwd;
  const d = a.dir;
  let res;
  try {
    res = await window.api.listDocs(c, d);
  } catch {
    res = EMPTY_LIST;
  }
  if (activeAgent() !== a || dashboardShown()) return; // switched meanwhile
  if (!isDocList(res) || !res.docs.some((x) => x.rel === rel)) {
    await confirmDialog('Docs', NOT_IN_FOLDERS, { alert: true });
    return;
  }
  remembered.set(c, rel);
  if (!open) {
    setOpen(true); // loadFolder shows the remembered doc
  } else if (cwd !== c) {
    cwd = c;
    dir = d;
    expanded.clear();
    loadFolder();
  } else {
    ++listReq; // drop a poll that started before this list
    applyList(res);
    showEmpty(false);
    if (rel !== currentRel) showDoc(rel);
  }
}

new MutationObserver(syncDocsPanel).observe(els.stage, { attributes: true, attributeFilter: ['class'] });

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------

new MutationObserver(() => {
  if (open && lastHtml !== null) renderFrame(lastHtml, true);
}).observe(root, { attributes: true, attributeFilter: ['data-theme'] });

// ---------------------------------------------------------------------------
// Resize — drag the splitter to set --docs-w (clamped, persisted)
// ---------------------------------------------------------------------------

try {
  const saved = Number(localStorage.getItem(WIDTH_KEY));
  if (saved) root.style.setProperty('--docs-w', `${clampWidth(saved)}px`);
} catch {
  /* storage unavailable: keep the default width */
}

let resizing = false;
els.docsResizer.addEventListener('mousedown', (e) => {
  resizing = true;
  document.body.classList.add('resizing');
  e.preventDefault();
});
window.addEventListener('mousemove', (e) => {
  if (!resizing) return;
  const w = clampWidth(els.stage.getBoundingClientRect().right - e.clientX);
  root.style.setProperty('--docs-w', `${w}px`);
});
window.addEventListener('mouseup', () => {
  if (!resizing) return;
  resizing = false;
  document.body.classList.remove('resizing');
  const w = parseInt(getComputedStyle(root).getPropertyValue('--docs-w'), 10);
  try {
    localStorage.setItem(WIDTH_KEY, String(w));
  } catch {
    /* storage unavailable: width just won't persist */
  }
  refitAll();
});
