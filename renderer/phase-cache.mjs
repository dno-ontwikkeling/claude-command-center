'use strict';

// ---------------------------------------------------------------------------
// Workflow phase cache. `renderSidebar` rebuilds every row on each poll, so rows
// and the stage bar paint the phase from this module-level Map (key `cwd|slug`
// -> the window.api.workflowPhase result, null when there is none) and never
// fetch on draw. Kept off the agent objects: those are persisted and sent to the
// phone. `refreshPhase` and `pinNewAgents` update it out-of-band with one
// request in flight per key (per agent for pins); a trigger that arrives while
// that request is out is not dropped but runs it once more when it settles, so
// a step ticked just after a read still shows within about a second.
// Subscribers (sidebar rows, stage bar) repaint in place. Depends on state.js
// only, so the git module and the stage bar can both import it without a cycle.
// ---------------------------------------------------------------------------

import { agents, dormant, persistAgents, notifyAgentsChanged } from './state.js';
import { isUnderDir } from './agent-phase.mjs';

/** @type {Map<string, { slug: string, phase: string | null, rel: string, done: number, total: number } | null>} */
export const phaseCache = new Map();
const phaseSubs = new Set();

export const phaseKey = (cwd, slug) => `${cwd}|${slug}`;

export function onPhaseChanged(cb) {
  phaseSubs.add(cb);
  return () => phaseSubs.delete(cb);
}

// Also called by the git module: whether a row names its slug depends on the
// branch.
export function emitPhaseChanged() {
  for (const cb of phaseSubs) cb();
}

// The slug an agent or dormant record tracks, else ''.
export const trackedSlug = (x) => (x && x.feature && x.feature.mode === 'slug' ? x.feature.slug : '');

const phaseBusy = new Set();
const phaseAgain = new Set();

export function refreshPhase(dir, cwd, slug) {
  if (!cwd || !slug) return;
  const key = phaseKey(cwd, slug);
  if (phaseBusy.has(key)) {
    phaseAgain.add(key);
    return;
  }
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
      if (phaseAgain.delete(key)) refreshPhase(dir, cwd, slug);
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
// slug. `dirs` scopes it like refreshAllPhases. Dormant records never pin.
export function pinNewAgents({ dirs } = {}) {
  for (const [id, a] of agents) {
    if (!a.feature || a.feature.mode !== 'new' || !a.cwd) continue;
    if (dirs && !dirs.some((d) => isUnderDir(a.cwd, d))) continue;
    pinAgent(id, a);
  }
}

const pinBusy = new Set();
const pinAgain = new Set();

function pinAgent(id, a) {
  if (pinBusy.has(id)) {
    pinAgain.add(id);
    return;
  }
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
      if (!pinAgain.delete(id)) return;
      const cur = agents.get(id);
      if (cur && cur.feature && cur.feature.mode === 'new' && cur.cwd) pinAgent(id, cur);
    });
}
