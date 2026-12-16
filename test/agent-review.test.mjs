import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REVIEW, holdsReview, clearsReview, restoredStatus, dormantDotClass, reviewHookAction } from '../renderer/agent-review.mjs';

test('the in-review status value', () => {
  assert.equal(REVIEW, 'in-review');
});

test('in review holds against automatic states, but not against an exit or a crash', () => {
  for (const s of ['busy', 'idle', 'done', 'unseen', 'needs-input', 'rate-limited']) assert.equal(holdsReview(s), true, s);
  assert.equal(holdsReview('dead'), false);
  assert.equal(holdsReview('error'), false);
});

test('only real work clears in review: a submitted prompt, a tool call or the working spinner', () => {
  assert.equal(clearsReview({ event: 'UserPromptSubmit' }), true);
  assert.equal(clearsReview({ event: 'PreToolUse' }), true);
  assert.equal(clearsReview({ kind: 'working' }), true);
});

test('session start (fires on resume), turn end, notifications and repaints keep in review', () => {
  for (const event of ['SessionStart', 'Stop', 'Notification', 'SessionEnd', undefined]) assert.equal(clearsReview({ event }), false, String(event));
  for (const kind of ['needs-input', 'rate-limited', null, undefined]) assert.equal(clearsReview({ kind }), false, String(kind));
  assert.equal(clearsReview({}), false);
});

test('a resumed agent starts in review when its record is, else busy', () => {
  assert.equal(restoredStatus({ inReview: true }), 'in-review');
  assert.equal(restoredStatus({}), 'busy');
  assert.equal(restoredStatus(undefined), 'busy');
  assert.equal(restoredStatus(null), 'busy');
});

test('a sleeping row adds the in-review class only when the record is in review', () => {
  assert.equal(dormantDotClass({ inReview: true }), 'dormant in-review');
  assert.equal(dormantDotClass({}), 'dormant');
});

// Persistence: the flag rides on the dormant record (state.js record/persist/
// loadDormant), so it survives sleep, restart and resume. localStorage is
// stubbed; state.js touches it only inside these functions.
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
const { agents, dormant, record, persistAgents, loadDormant } = await import('../renderer/state.js');

const live = (over) => ({ dir: 'C:/p/app', cwd: 'C:/p/app', branch: 'feat/x', isMain: true, label: 'Agent 1', sessionId: 's1', used: true, order: 1, lastActive: 5, ...over });

test('record() saves inReview only when set, so other records are unchanged', () => {
  assert.equal(record('a', live({ inReview: true })).inReview, true);
  assert.equal('inReview' in record('a', live()), false);
  assert.equal('inReview' in record('a', live({ inReview: false })), false);
});

test('in review round-trips through persistAgents() and loadDormant()', () => {
  agents.clear();
  dormant.clear();
  agents.set('a', live({ inReview: true }));
  agents.set('b', live({ sessionId: 's2' }));
  persistAgents();
  agents.clear();
  loadDormant();
  assert.equal(dormant.get('a').inReview, true);
  assert.equal(dormant.get('b').inReview, undefined);
  dormant.clear();
});

test('a saved record from before the flag existed loads as not in review', () => {
  dormant.clear();
  store.set('savedAgents', JSON.stringify([{ id: 'old', dir: 'C:/p/app', cwd: 'C:/p/app', sessionId: 's9', label: 'Agent 1' }]));
  loadDormant();
  assert.equal(dormant.get('old').inReview, undefined);
  assert.equal(restoredStatus(dormant.get('old')), 'busy');
  assert.equal(dormantDotClass(dormant.get('old')), 'dormant');
  dormant.clear();
});

// What an in-review agent does with a hook (handleAgentEvent applies it).
test('hooks on an in-review agent: real work clears, an exit passes, everything else holds', () => {
  assert.equal(reviewHookAction({ event: 'UserPromptSubmit', status: 'busy', current: 'in-review' }), 'clear');
  assert.equal(reviewHookAction({ event: 'PreToolUse', status: 'busy', current: 'in-review' }), 'clear');
  assert.equal(reviewHookAction({ event: 'SessionEnd', status: 'dead', current: 'in-review' }), 'pass');
  for (const [event, status] of [['SessionStart', 'busy'], ['Stop', 'idle'], ['Notification', 'needs-input']]) {
    assert.equal(reviewHookAction({ event, status, current: 'in-review' }), 'hold', event);
  }
});

// Regression: /clear fires SessionEnd (row shows ENDED) and then SessionStart.
// The live session must come back as In review, not stay ENDED.
test('a session that comes back after an exit (/clear) restores In review', () => {
  assert.equal(reviewHookAction({ event: 'SessionEnd', status: 'dead', current: 'in-review' }), 'pass');
  assert.equal(reviewHookAction({ event: 'SessionStart', status: 'busy', current: 'dead' }), 'restore');
  assert.equal(reviewHookAction({ event: 'UserPromptSubmit', status: 'busy', current: 'dead' }), 'clear');
});
