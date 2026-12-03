'use strict';

import { els } from './dom.js';
import { spawn } from './agents.js';
import { trackOptions } from './agent-phase.mjs';

// ---------------------------------------------------------------------------
// Desktop session start and the "Track feature" chooser. Every desktop spawn
// site calls startSession(); phone and `/command` spawns (agents.js
// remoteCommands.spawn) never come through here, because they run under a 5 s
// timeout and cannot wait on a modal (test/renderer-contract.test.mjs).
// ---------------------------------------------------------------------------

const CHECK =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

// Pointer input in the first moments after the modal opens is ignored: the
// second click of a double click on the button that opened it would otherwise
// land on the overlay (cancelling) or on an option (picking one by accident).
const POINTER_GRACE_MS = 350;

// One chooser at a time. Set before the features are fetched, so a second
// click while that request is in flight does not open a second modal.
let busy = false;

/** The feature value for a picked option; New takes its `since` now. */
function featureFor(opt) {
  if (opt.mode === 'slug') return { mode: 'slug', slug: opt.slug };
  if (opt.mode === 'new') return { mode: 'new', since: Date.now() };
  return { mode: 'none' };
}

function optionRow(opt, i) {
  const li = document.createElement('li');
  li.id = `track-opt-${i}`;
  li.className = 'track-opt';
  li.setAttribute('role', 'option');
  li.setAttribute('aria-selected', 'false');
  li.setAttribute('aria-checked', String(opt.checked));
  li.dataset.i = String(i);

  const check = document.createElement('span');
  check.className = 'track-check';
  check.innerHTML = opt.checked ? CHECK : '';

  const name = document.createElement('span');
  name.className = 'track-name';
  name.textContent = opt.mode === 'slug' ? opt.slug : opt.mode === 'new' ? 'New — pin the first one created' : 'None';
  if (opt.mode === 'slug') name.title = opt.slug;
  li.append(check, name);

  if (opt.mode === 'slug' && opt.phase) {
    const phase = document.createElement('span');
    phase.className = 'track-phase';
    phase.textContent = opt.phase;
    li.appendChild(phase);
  }
  return li;
}

/** Show the modal; resolves the picked option, or null on Escape or an outside click. */
function showChooser(opts, focusIndex) {
  return new Promise((resolve) => {
    const opener = document.activeElement;
    const openedAt = Date.now();
    const rows = opts.map(optionRow);
    let focus = focusIndex;

    els.trackList.replaceChildren(...rows);
    els.trackOverlay.hidden = false;

    const setFocus = (i) => {
      focus = Math.max(0, Math.min(rows.length - 1, i));
      rows.forEach((r, k) => r.setAttribute('aria-selected', String(k === focus)));
      els.trackList.setAttribute('aria-activedescendant', rows[focus].id);
      rows[focus].scrollIntoView({ block: 'nearest' });
    };

    const done = (opt) => {
      document.removeEventListener('keydown', onKey, true);
      els.trackOverlay.removeEventListener('mousedown', onOverlayDown);
      els.trackList.removeEventListener('click', onListClick);
      els.trackClose.removeEventListener('click', onCloseClick);
      els.trackOverlay.hidden = true;
      els.trackList.replaceChildren();
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
      resolve(opt);
    };

    const onKey = (e) => {
      if (e.key === 'ArrowDown') setFocus(focus + 1);
      else if (e.key === 'ArrowUp') setFocus(focus - 1);
      else if (e.key === 'Home') setFocus(0);
      else if (e.key === 'End') setFocus(rows.length - 1);
      else if (e.key === 'PageDown') setFocus(focus + 8);
      else if (e.key === 'PageUp') setFocus(focus - 8);
      else if (e.key === 'Enter') done(opts[focus]);
      else if (e.key === 'Escape') done(null);
      else if (e.key === 'Tab') els.trackList.focus();
      else return;
      // The chooser owns the keyboard while it is open.
      e.preventDefault();
      e.stopPropagation();
    };
    const fresh = () => Date.now() - openedAt >= POINTER_GRACE_MS;
    const onOverlayDown = (e) => {
      if (e.target === els.trackOverlay && fresh()) done(null);
    };
    const onListClick = (e) => {
      const row = e.target.closest('.track-opt');
      if (row && fresh()) done(opts[Number(row.dataset.i)]);
    };
    const onCloseClick = () => done(null);

    document.addEventListener('keydown', onKey, true);
    els.trackOverlay.addEventListener('mousedown', onOverlayDown);
    els.trackList.addEventListener('click', onListClick);
    els.trackClose.addEventListener('click', onCloseClick);
    setFocus(focus);
    els.trackList.focus();
  });
}

/**
 * Ask which feature a session in `cwd` tracks. Resolves a feature value
 * ({ mode: 'slug', slug } | { mode: 'new', since } | { mode: 'none' }), or null
 * when cancelled or another chooser is already open. `current` is marked.
 * With `always` (the row menu) a folder without features still shows New and
 * None; without it (starting a session) such a folder asks nothing and gets New.
 * @param {string} dir
 * @param {string} cwd
 * @param {{ mode: string, slug?: string } | null | undefined} current
 * @param {{ always?: boolean }} [o]
 */
export async function chooseFeature(dir, cwd, current, { always = false } = {}) {
  if (busy) return null;
  busy = true;
  try {
    const features = await window.api.workflowFeatures(dir, cwd).catch(() => null);
    let opts = trackOptions(features, current);
    if (!opts) {
      if (!always) return { mode: 'new', since: Date.now() };
      opts = [
        { mode: 'new', checked: current?.mode === 'new' },
        { mode: 'none', checked: current?.mode === 'none' },
      ];
    }
    const checked = opts.findIndex((o) => o.checked);
    const picked = await showChooser(opts, checked >= 0 ? checked : opts.findIndex((o) => o.mode === 'new'));
    return picked ? featureFor(picked) : null;
  } finally {
    busy = false;
  }
}

/**
 * Start a desktop session, asking which feature it tracks when the folder has
 * any. Returns the agent id, or null when cancelled (nothing is started).
 */
export async function startSession(dir, cwd, branch, isMain) {
  const feature = await chooseFeature(dir, cwd, null);
  if (!feature) return null;
  return spawn(dir, cwd, branch, isMain, null, { feature });
}
