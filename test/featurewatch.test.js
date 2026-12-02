'use strict';

const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFeatureWatcher } = require('../featurewatch');

const A = path.resolve('/fw-test/a');
const B = path.resolve('/fw-test/b');
const rootOf = (d) => path.join(d, '.workflow');

// A fake fs: `present` holds the existing paths, `handles` every watcher made.
function makeEnv() {
  const present = new Set();
  const handles = [];
  const calls = [];
  const changes = [];
  const env = {
    present,
    handles,
    calls,
    changes,
    exists: (p) => present.has(p),
    watch(p, opts, listener) {
      const h = new EventEmitter();
      h.path = p;
      h.opts = opts;
      h.listener = listener;
      h.closed = false;
      h.close = () => {
        h.closed = true;
      };
      calls.push(p);
      handles.push(h);
      return h;
    },
    open: () => handles.filter((h) => !h.closed),
    onChange: (dirs) => changes.push(dirs),
  };
  return env;
}

let env;
let fw;
const make = () => {
  fw = createFeatureWatcher({
    watch: env.watch,
    exists: env.exists,
    onChange: env.onChange,
    debounceMs: 150,
    rearmMs: 1000,
  });
  return fw;
};

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  env = makeEnv();
});

afterEach(() => {
  if (fw) fw.dispose();
  fw = null;
  mock.timers.reset();
});

test('arms only when <dir>/.workflow exists, and watches that root recursively, never the dir', () => {
  env.present.add(rootOf(A));
  make().set([A, B]);
  assert.deepEqual(env.calls, [rootOf(A)]);
  assert.equal(env.handles[0].opts.recursive, true);
});

test('arming reports the dir as changed after the debounce', () => {
  env.present.add(rootOf(A));
  make().set([A]);
  assert.deepEqual(env.changes, []);
  mock.timers.tick(149);
  assert.deepEqual(env.changes, []);
  mock.timers.tick(5);
  assert.deepEqual(env.changes, [[A]]);
});

test('a root that appears later is armed within one rearm interval and reported', () => {
  make().set([A]);
  mock.timers.tick(2500);
  assert.deepEqual(env.calls, []);
  assert.deepEqual(env.changes, []);
  env.present.add(rootOf(A));
  mock.timers.tick(1000);
  assert.deepEqual(env.calls, [rootOf(A)]);
  mock.timers.tick(200);
  assert.deepEqual(env.changes, [[A]]);
});

test('set does not re-arm a dir that is already watched', () => {
  env.present.add(rootOf(A));
  make().set([A]);
  fw.set([A]);
  mock.timers.tick(3000);
  assert.equal(env.calls.length, 1);
});

test('events under state/ and memory/ are ignored (backslash, forward slash, mixed case)', () => {
  env.present.add(rootOf(A));
  make().set([A]);
  mock.timers.tick(200);
  env.changes.length = 0;
  const h = env.handles[0];
  for (const f of ['state\\x.json', 'state/x.json', 'State\\X.json', 'MEMORY\\notes.md', 'memory/a/b.md', 'state', 'memory']) {
    h.listener('change', f);
  }
  mock.timers.tick(500);
  assert.deepEqual(env.changes, []);
  h.listener('change', 'stateful\\x.md');
  mock.timers.tick(150);
  assert.deepEqual(env.changes, [[A]]);
});

test('other feature files and a Buffer filename report a change', () => {
  env.present.add(rootOf(A));
  make().set([A]);
  mock.timers.tick(200);
  env.changes.length = 0;
  env.handles[0].listener('change', Buffer.from('feat\\spec.md'));
  mock.timers.tick(150);
  assert.deepEqual(env.changes, [[A]]);
});

test('a null or empty filename counts as a change', () => {
  env.present.add(rootOf(A));
  make().set([A]);
  mock.timers.tick(200);
  env.changes.length = 0;
  env.handles[0].listener('change', null);
  mock.timers.tick(150);
  assert.deepEqual(env.changes, [[A]]);
  env.handles[0].listener('change', '');
  mock.timers.tick(150);
  assert.deepEqual(env.changes, [[A], [A]]);
});

test('a rename while the root still exists is just a change', () => {
  env.present.add(rootOf(A));
  make().set([A]);
  mock.timers.tick(200);
  env.changes.length = 0;
  env.handles[0].listener('rename', 'feat');
  mock.timers.tick(150);
  assert.deepEqual(env.changes, [[A]]);
  assert.equal(env.handles[0].closed, false);
});

test('root rename with the root gone closes the watcher, goes pending, and re-arms when it returns', () => {
  env.present.add(rootOf(A));
  make().set([A]);
  mock.timers.tick(200);
  env.changes.length = 0;
  env.present.delete(rootOf(A));
  env.handles[0].listener('rename', null);
  assert.equal(env.handles[0].closed, true);
  mock.timers.tick(150);
  assert.deepEqual(env.changes, [[A]]);
  mock.timers.tick(3000);
  assert.equal(env.calls.length, 1);
  env.present.add(rootOf(A));
  mock.timers.tick(1000);
  assert.equal(env.calls.length, 2);
  assert.equal(env.handles[1].closed, false);
  mock.timers.tick(150);
  assert.equal(env.changes.length, 2);
});

test('a watcher error closes it, goes pending, and re-arms within a second', () => {
  env.present.add(rootOf(A));
  make().set([A]);
  mock.timers.tick(200);
  env.changes.length = 0;
  env.handles[0].emit('error', new Error('EPERM'));
  assert.equal(env.handles[0].closed, true);
  mock.timers.tick(1000);
  assert.equal(env.calls.length, 2);
  assert.equal(env.open().length, 1);
});

test('debounce restarts on each event and is per root', () => {
  env.present.add(rootOf(A));
  env.present.add(rootOf(B));
  make().set([A, B]);
  mock.timers.tick(200);
  env.changes.length = 0;
  const [ha, hb] = env.handles;
  ha.listener('change', 'f1');
  mock.timers.tick(100);
  ha.listener('change', 'f2');
  mock.timers.tick(100);
  assert.deepEqual(env.changes, []);
  hb.listener('change', 'f3');
  mock.timers.tick(50);
  assert.deepEqual(env.changes, [[A]]);
  mock.timers.tick(100);
  assert.deepEqual(env.changes, [[A], [B]]);
});

test('roots whose debounce fires together are batched into one onChange', () => {
  env.present.add(rootOf(A));
  env.present.add(rootOf(B));
  make().set([A, B]);
  mock.timers.tick(200);
  assert.deepEqual(env.changes, [[A, B]]);
});

test('set closes dirs that are no longer listed and does not re-arm them', () => {
  env.present.add(rootOf(A));
  env.present.add(rootOf(B));
  make().set([A, B]);
  fw.set([B]);
  assert.equal(env.handles[0].closed, true);
  assert.equal(env.handles[1].closed, false);
  mock.timers.tick(3000);
  assert.equal(env.calls.length, 2);
  fw.set([]);
  assert.equal(env.open().length, 0);
});

test('a dir removed by set has no pending report', () => {
  env.present.add(rootOf(A));
  make().set([A]);
  fw.set([]);
  mock.timers.tick(500);
  assert.deepEqual(env.changes, []);
});

test('close(dir) closes the dir and everything under it, not siblings, and it is not re-armed', () => {
  const sub = path.join(A, 'wt', 'one');
  const sibling = A + '-other';
  for (const d of [A, sub, sibling, B]) env.present.add(rootOf(d));
  make().set([A, sub, sibling, B]);
  mock.timers.tick(200);
  env.changes.length = 0;
  fw.close(A);
  const closed = env.handles.filter((h) => h.closed).map((h) => h.path).sort();
  assert.deepEqual(closed, [rootOf(A), rootOf(sub)].sort());
  assert.equal(env.open().length, 2);
  mock.timers.tick(5000);
  assert.equal(env.calls.length, 4);
});

test('close(dir) compares case-insensitively on Windows and ignores separator style', { skip: process.platform !== 'win32' }, () => {
  env.present.add(rootOf(A));
  make().set([A]);
  fw.close(A.toUpperCase().replace(/\\/g, '/'));
  assert.equal(env.handles[0].closed, true);
});

test('close before a remove leaves no open handle, even with a debounce pending', () => {
  env.present.add(rootOf(A));
  make().set([A]);
  env.handles[0].listener('change', 'spec.md');
  fw.close(A);
  assert.equal(env.open().length, 0);
  mock.timers.tick(3000);
  assert.deepEqual(env.changes, []);
  assert.equal(env.calls.length, 1);
});

test('close of a pending dir stops it re-arming; a later set lists it again', () => {
  make().set([A]);
  fw.close(A);
  env.present.add(rootOf(A));
  mock.timers.tick(3000);
  assert.deepEqual(env.calls, []);
  fw.set([A]);
  assert.deepEqual(env.calls, [rootOf(A)]);
});

test('dispose closes everything and stops all timers', () => {
  env.present.add(rootOf(A));
  make().set([A, B]);
  fw.dispose();
  assert.equal(env.open().length, 0);
  env.present.add(rootOf(B));
  mock.timers.tick(5000);
  assert.deepEqual(env.changes, []);
  assert.equal(env.calls.length, 1);
});

test('events from a closed handle are ignored', () => {
  env.present.add(rootOf(A));
  make().set([A]);
  mock.timers.tick(200);
  env.changes.length = 0;
  const h = env.handles[0];
  fw.close(A);
  h.listener('change', 'spec.md');
  mock.timers.tick(500);
  assert.deepEqual(env.changes, []);
});

test('a watch that throws leaves the root pending and retries', () => {
  env.present.add(rootOf(A));
  let fail = true;
  fw = createFeatureWatcher({
    watch: (...a) => {
      if (fail) throw new Error('EMFILE');
      return env.watch(...a);
    },
    exists: env.exists,
    onChange: env.onChange,
    debounceMs: 150,
    rearmMs: 1000,
  });
  fw.set([A]);
  assert.equal(env.calls.length, 0);
  fail = false;
  mock.timers.tick(1000);
  assert.equal(env.calls.length, 1);
});

test('defaults: real fs arms an existing .workflow and reports a created file', async () => {
  mock.timers.reset();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-fw-'));
  fs.mkdirSync(path.join(root, '.workflow', 'feat'), { recursive: true });
  const seen = [];
  const real = createFeatureWatcher({ onChange: (d) => seen.push(d), debounceMs: 20, rearmMs: 50 });
  try {
    real.set([root]);
    await new Promise((r) => setTimeout(r, 150));
    seen.length = 0;
    fs.writeFileSync(path.join(root, '.workflow', 'feat', 'spec.md'), 'x');
    await new Promise((r) => setTimeout(r, 400));
    assert.ok(seen.length >= 1, 'a change was reported');
    assert.deepEqual(seen[0], [root]);
  } finally {
    real.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
