'use strict';

// ---------------------------------------------------------------------------
// Per-agent git cache. Fetching branch + diffstat spawns git in the single-
// threaded main process, which stalls every PTY — so we never do it during a
// render. Instead each agent caches branch/diffStat on itself; rows render from
// the cache, and this module refreshes it out-of-band (lazily when a row first
// appears, on demand, and via app.js's shared foreground timer/event-driven
// git:changed handler — no timer of its own here). Split out of sidebar.js so
// the render path stays purely git-free. The workflow phase has its own cache
// (phase-cache.mjs).
// ---------------------------------------------------------------------------

import { agents, state } from './state.js';
import { updateStageBar, refreshAheadBehind } from './stage.js';
import { isUnderDir } from './agent-phase.mjs';
import { emitPhaseChanged } from './phase-cache.mjs';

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
