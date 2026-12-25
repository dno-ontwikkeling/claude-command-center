'use strict';

// ---------------------------------------------------------------------------
// Pure helpers for mirroring the agent list to main (for `/command`). No DOM
// or window.api use, so they're unit tested (test/agent-sync.test.mjs); the
// wiring (subscriptions, window.api calls, commands) lives in agents.js.
// ---------------------------------------------------------------------------

// `label` is the same display label the sidebar shows (passed in, so this
// module stays free of state.js imports).
export function buildAgentSnapshot(agents, dormant, displayLabel) {
  const out = [];
  for (const [id, a] of agents) {
    out.push({
      id,
      label: displayLabel(a),
      dir: a.dir,
      cwd: a.cwd,
      branch: a.branch ?? null,
      isMain: a.isMain !== false,
      status: a.status || 'busy',
      dormant: false,
    });
  }
  for (const [id, d] of dormant) {
    out.push({
      id,
      label: displayLabel(d),
      dir: d.dir,
      cwd: d.cwd,
      branch: d.branch ?? null,
      isMain: d.isMain !== false,
      status: 'dead',
      dormant: true,
    });
  }
  return out;
}

export function snapshotChanged(prev, next) {
  return prev === null || JSON.stringify(prev) !== JSON.stringify(next);
}

// Debounced, change-only pusher. Status flips busy<->idle on every output lull,
// so bursts are coalesced and identical snapshots never cross IPC.
export function createSnapshotPusher({ build, push, delayMs = 150, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null;
  let last = null;
  function flush() {
    timer = null;
    const list = build();
    if (!snapshotChanged(last, list)) return;
    last = list;
    push(list);
  }
  return {
    schedule() {
      if (timer !== null) clearTimer(timer);
      timer = setTimer(flush, delayMs);
    },
  };
}
