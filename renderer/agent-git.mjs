'use strict';

// ---------------------------------------------------------------------------
// Per-agent git cache. Fetching branch + diffstat spawns git in the single-
// threaded main process, which stalls every PTY — so we never do it during a
// render. Instead each agent caches branch/diffStat on itself; rows render from
// the cache, and this module refreshes it out-of-band (lazily when a row first
// appears, on demand, and via app.js's shared foreground timer/event-driven
// git:changed handler — no timer of its own here). Split out of sidebar.js so
// the render path stays purely git-free.
// ---------------------------------------------------------------------------

import { agents, dormant, state, persistAgents, notifyAgentsChanged } from './state.js';
import { updateStageBar, refreshAheadBehind } from './stage.js';

// Refresh one agent's cached branch + diffstat, updating its row in place.
// `_gitBusy` dedupes concurrent fetches; `_gitFetched` gates the lazy first pull.
export function refreshAgentGit(id, a) {
  if (a._gitBusy) return; // in-flight fetch for this agent already; skip
  a._gitBusy = true;
  a._gitFetched = true;
  Promise.all([window.api.gitBranch(a.cwd), window.api.gitDiffStat(a.cwd)])
    .then(([b, d]) => {
      // Branch can change under us (user runs git switch in the terminal).
      if (b && b !== a.branch) {
        a.branch = b;
        if (a.labelEl && !a.customLabel) a.labelEl.textContent = b;
        emitPhaseChanged(); // whether the row names its slug depends on the branch
      }
      if (d) a.diffStat = d;
      if (id === state.activeId) {
        updateStageBar(); // pass strip shows branch + changes
        refreshAheadBehind(id, a);
      }
    })
    .finally(() => {
      a._gitBusy = false;
    });
}

// True if `cwd` is `dir` itself or nested under it. Path-string comparison
// only (no fs access from the renderer); normalizes separators and case so it
// still works with mixed slashes and Windows' case-insensitive paths.
function isUnderDir(cwd, dir) {
  if (!cwd || !dir) return false;
  const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const c = norm(cwd);
  const d = norm(dir);
  return c === d || c.startsWith(`${d}/`);
}

// `dir`, when given, scopes the refresh to agents whose cwd is under that dir —
// a single-repo git change (e.g. a commit in one worktree) shouldn't spawn a
// `git diff` for every other live agent. Omit `dir` for a full refresh (the
// foreground poll floor, and the fallback when the changed dir is unknown).
export function refreshAllAgentsGit(dir) {
  for (const [id, a] of agents) {
    if (dir && !isUnderDir(a.cwd, dir)) continue;
    refreshAgentGit(id, a);
  }
}

// ---------------------------------------------------------------------------
// Workflow phase cache. `renderSidebar` rebuilds every row on each poll, so rows
// paint the phase from this module-level Map (key `cwd|slug` -> the
// window.api.workflowPhase result, null when there is none) and never fetch on
// draw. Kept off the agent objects: those are persisted and sent to the phone.
// `refreshPhase` updates it out-of-band, one request in flight per key, and tells
// the subscriber (the sidebar), which repaints the spans in place.
// ---------------------------------------------------------------------------

/** @type {Map<string, { slug: string, phase: string | null, rel: string, done: number, total: number } | null>} */
export const phaseCache = new Map();
const phaseBusy = new Set();
const phaseSubs = new Set();

export const phaseKey = (cwd, slug) => `${cwd}|${slug}`;

export function onPhaseChanged(cb) {
  phaseSubs.add(cb);
  return () => phaseSubs.delete(cb);
}

function emitPhaseChanged() {
  for (const cb of phaseSubs) cb();
}

// The slug an agent or dormant record tracks, else ''.
export const trackedSlug = (x) => (x && x.feature && x.feature.mode === 'slug' ? x.feature.slug : '');

export function refreshPhase(dir, cwd, slug) {
  if (!cwd || !slug) return;
  const key = phaseKey(cwd, slug);
  if (phaseBusy.has(key)) return;
  phaseBusy.add(key);
  window.api
    .workflowPhase(dir, cwd, slug)
    .then((s) => {
      const next = s || null;
      const had = phaseCache.has(key);
      const changed = JSON.stringify(phaseCache.get(key) ?? null) !== JSON.stringify(next);
      phaseCache.set(key, next);
      if (changed || !had) emitPhaseChanged();
    })
    .catch(() => {
      /* keep what we had; the next trigger retries */
    })
    .finally(() => {
      phaseBusy.delete(key);
    });
}

// Refresh the phase of every live and sleeping agent that tracks a feature.
// `dirs` scopes it to agents whose cwd is under one of them (workflow:changed);
// `missingOnly` skips keys already cached (lifecycle changes, boot of new rows).
export function refreshAllPhases({ dirs, missingOnly } = {}) {
  for (const x of [...agents.values(), ...dormant.values()]) {
    const slug = trackedSlug(x);
    if (!slug || !x.cwd) continue;
    if (dirs && !dirs.some((d) => isUnderDir(x.cwd, d))) continue;
    if (missingOnly && phaseCache.has(phaseKey(x.cwd, slug))) continue;
    refreshPhase(x.dir, x.cwd, slug);
  }
}

// Live agents on "New — pin the first one created": ask main for the first
// feature created since the agent started tracking, and on a hit track that
// slug. One request in flight per agent; dormant records never pin.
const pinBusy = new Set();
export function pinNewAgents() {
  for (const [id, a] of agents) {
    if (!a.feature || a.feature.mode !== 'new' || !a.cwd || pinBusy.has(id)) continue;
    pinBusy.add(id);
    const since = a.feature.since;
    window.api
      .workflowPin(a.dir, a.cwd, since)
      .then((slug) => {
        const cur = agents.get(id);
        // Gone, or re-chosen (a new `since`) while the request was out.
        if (!slug || !cur || !cur.feature || cur.feature.mode !== 'new' || cur.feature.since !== since) return;
        cur.feature = { mode: 'slug', slug };
        persistAgents();
        refreshPhase(cur.dir, cur.cwd, slug);
        notifyAgentsChanged();
      })
      .catch(() => {
        /* the next trigger asks again */
      })
      .finally(() => {
        pinBusy.delete(id);
      });
  }
}
