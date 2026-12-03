import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// renderer/phase-cache.mjs talks to main only through window.api; a fake one
// with promises the test settles by hand shows what happens to triggers that
// arrive while a request is out.
const calls = [];
function deferredCall(name, args) {
  let resolve;
  const p = new Promise((r) => {
    resolve = r;
  });
  const call = { name, args, settled: false };
  call.resolve = (v) => {
    call.settled = true;
    resolve(v);
  };
  calls.push(call);
  return p;
}
globalThis.window = {
  api: {
    workflowPhase: (dir, cwd, slug) => deferredCall('phase', { dir, cwd, slug }),
    workflowPin: (dir, cwd, since) => deferredCall('pin', { dir, cwd, since }),
  },
};

const { agents } = await import('../renderer/state.js');
const { phaseCache, phaseKey, refreshPhase, pinNewAgents, onPhaseChanged } = await import('../renderer/phase-cache.mjs');

const settle = () => new Promise((r) => setImmediate(r));
// Answer every open request with null, including re-runs they trigger, so no
// request is still in flight when the next test starts.
async function drain() {
  for (let open = calls.filter((c) => !c.settled); open.length; open = calls.filter((c) => !c.settled)) {
    for (const c of open) c.resolve(null);
    await settle();
  }
}
const callsOf = (name) => calls.filter((c) => c.name === name);
const st = (done, total) => ({ slug: 'foo', phase: 'work', rel: '.workflow/foo/plan.md', done, total });

beforeEach(async () => {
  await drain();
  calls.length = 0;
  agents.clear();
  phaseCache.clear();
});

test('refreshPhase: one request per key at a time', async () => {
  refreshPhase('/p', '/p', 'foo');
  assert.equal(callsOf('phase').length, 1);
  callsOf('phase')[0].resolve(st(2, 5));
  await settle();
  assert.deepEqual(phaseCache.get(phaseKey('/p', 'foo')), st(2, 5));
  assert.equal(callsOf('phase').length, 1, 'no trigger while it ran, so no second request');
});

test('refreshPhase: a trigger while the request is out runs it once more, so the newer state lands', async () => {
  let emits = 0;
  const off = onPhaseChanged(() => emits++);
  refreshPhase('/p', '/p', 'foo');
  refreshPhase('/p', '/p', 'foo'); // a step ticked while the first read was out
  refreshPhase('/p', '/p', 'foo');
  assert.equal(callsOf('phase').length, 1, 'still one request in flight');
  callsOf('phase')[0].resolve(st(2, 5)); // read before the tick
  await settle();
  assert.equal(callsOf('phase').length, 2, 'the dropped triggers re-run once');
  callsOf('phase')[1].resolve(st(3, 5));
  await settle();
  assert.deepEqual(phaseCache.get(phaseKey('/p', 'foo')), st(3, 5));
  assert.equal(callsOf('phase').length, 2);
  assert.equal(emits, 2);
  off();
});

test('pinNewAgents: with dirs, only New agents under one of them ask', async () => {
  agents.set('a', { dir: '/p', cwd: '/wt/a', feature: { mode: 'new', since: 1 } });
  agents.set('b', { dir: '/p', cwd: '/wt/b', feature: { mode: 'new', since: 1 } });
  agents.set('c', { dir: '/p', cwd: '/wt/a', feature: { mode: 'slug', slug: 'foo' } });
  pinNewAgents({ dirs: ['/wt/a'] });
  assert.deepEqual(
    callsOf('pin').map((c) => c.args.cwd),
    ['/wt/a'],
  );
  pinNewAgents();
  assert.deepEqual(
    callsOf('pin').map((c) => c.args.cwd),
    ['/wt/a', '/wt/b'],
    'without dirs every New agent asks; a is still in flight so it does not ask twice',
  );
});

test('pinNewAgents: a trigger while the pin is out asks again once it settles', async () => {
  agents.set('a', { dir: '/p', cwd: '/wt/a', feature: { mode: 'new', since: 1 } });
  pinNewAgents();
  pinNewAgents(); // the first spec.md landed while the pin request was out
  assert.equal(callsOf('pin').length, 1);
  callsOf('pin')[0].resolve(null); // scanned before the file existed
  await settle();
  assert.equal(callsOf('pin').length, 2);
  callsOf('pin')[1].resolve('foo');
  await settle();
  assert.deepEqual(agents.get('a').feature, { mode: 'slug', slug: 'foo' });
});

test('pinNewAgents: re-chosen New while the pin is out drops the old answer and asks with the new since', async () => {
  agents.set('a', { dir: '/p', cwd: '/wt/a', feature: { mode: 'new', since: 1 } });
  pinNewAgents();
  agents.get('a').feature = { mode: 'new', since: 2 }; // "Track feature…" → New again
  pinNewAgents();
  callsOf('pin')[0].resolve('old');
  await settle();
  assert.deepEqual(agents.get('a').feature, { mode: 'new', since: 2 }, 'answer for the old since ignored');
  assert.equal(callsOf('pin').length, 2);
  assert.equal(callsOf('pin')[1].args.since, 2);
});
