'use strict';

// ---------------------------------------------------------------------------
// "In review": a manual, sticky mark for an agent whose work waits on a third-
// party review. Unlike the other Set status choices (a one-shot nudge, see
// forceStatus) it is a flag, `inReview`, saved with the agent record so it
// survives sleep, restart and resume. While it is set the row shows the
// in-review state and automatic status changes are ignored; only real work
// (a submitted prompt, a tool call, the TUI's working spinner) or another
// manual status clears it. Pure rules, no imports, so they are unit tested
// (test/agent-review.test.mjs); agent-status.mjs, agents.js, sidebar.js and
// dashboard.js apply them.
// ---------------------------------------------------------------------------

export const REVIEW = 'in-review';

// An exit or a crash still shows over in review; every automatic state
// (busy/idle/done/unseen/needs-input/rate-limited) is held off.
export const holdsReview = (status) => status !== 'dead' && status !== 'error';

// Hook events / output signals that mean the agent is working again.
// SessionStart is not one: it fires on every resume.
const CLEARING_EVENTS = new Set(['UserPromptSubmit', 'PreToolUse']);
export const clearsReview = ({ event, kind } = {}) => CLEARING_EVENTS.has(event) || kind === 'working';

// What an in-review agent does with a hook (handleAgentEvent applies it):
// 'clear' the mark on real work; let an exit 'pass' through so ENDED shows;
// 'restore' the mark when the session comes back after an exit (/clear fires
// SessionEnd, then SessionStart); otherwise 'hold' (no state change, no sound).
export function reviewHookAction({ event, status, current }) {
  if (clearsReview({ event })) return 'clear';
  if (status === 'dead') return 'pass';
  return holdsReview(current) ? 'hold' : 'restore';
}

// Initial status of a spawned agent, given the record it is resumed from.
export const restoredStatus = (record) => (record?.inReview ? REVIEW : 'busy');

// Signal-square class of a sleeping row (sidebar and dashboard).
export const dormantDotClass = (record) => (record.inReview ? `dormant ${REVIEW}` : 'dormant');
