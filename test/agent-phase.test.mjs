import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  normalizeFeature,
  trackOptions,
  rowPhase,
  phaseProgress,
  isUnderDir,
  isValidSlug as rendererIsValidSlug,
} from '../renderer/agent-phase.mjs';

const require = createRequire(import.meta.url);
const { isValidSlug } = require('../workflowphase.js');

const NOW = 1_700_000_000_000;

// --- normalizeFeature ------------------------------------------------------

test('normalizeFeature: missing or malformed values become None', () => {
  const bad = [
    undefined,
    null,
    'foo',
    42,
    [],
    {},
    { mode: 'bogus' },
    { mode: 'none', slug: 'x' },
    { mode: 'slug' },
    { mode: 'slug', slug: 5 },
    { mode: 'slug', slug: '' },
    { mode: 'slug', slug: 'a/b' },
    { mode: 'slug', slug: '..' },
    { mode: 'slug', slug: 'CON' },
    { mode: 'slug', slug: 'archive' },
    { mode: 'slug', slug: 'x'.repeat(81) },
  ];
  for (const v of bad) assert.deepEqual(normalizeFeature(v, NOW), { mode: 'none' }, JSON.stringify(v));
});

test('normalizeFeature: a valid slug is kept and nothing else', () => {
  assert.deepEqual(normalizeFeature({ mode: 'slug', slug: 'foo', since: 5, junk: 1 }, NOW), { mode: 'slug', slug: 'foo' });
  assert.deepEqual(normalizeFeature({ mode: 'slug', slug: 'v1.2-fix (2)' }, NOW), { mode: 'slug', slug: 'v1.2-fix (2)' });
});

test('normalizeFeature: New keeps a finite since, else uses now', () => {
  assert.deepEqual(normalizeFeature({ mode: 'new', since: 1234 }, NOW), { mode: 'new', since: 1234 });
  for (const since of [undefined, null, '5', NaN, Infinity, -Infinity, {}]) {
    assert.deepEqual(normalizeFeature({ mode: 'new', since }, NOW), { mode: 'new', since: NOW }, String(since));
  }
  assert.deepEqual(normalizeFeature({ mode: 'new' }, NOW), { mode: 'new', since: NOW });
});

test('normalizeFeature: None stays None', () => {
  assert.deepEqual(normalizeFeature({ mode: 'none' }, NOW), { mode: 'none' });
});

test('normalizeFeature does not mutate its input', () => {
  const v = Object.freeze({ mode: 'new' });
  assert.deepEqual(normalizeFeature(v, NOW), { mode: 'new', since: NOW });
});

// --- one slug rule on both sides -------------------------------------------

test('the renderer slug rule agrees with workflowphase.isValidSlug', () => {
  const samples = [
    'foo', 'a', 'v1.2-fix', 'v1.2-fix (2)', 'ünï', 'with space', 'a.b', 'x'.repeat(80), 'x'.repeat(81), '',
    '.', '..', '.hidden', 'trail.', 'trail ', 'a/b', 'a\\b', 'a<b', 'a>b', 'a:b', 'a"b', 'a|b', 'a?b', 'a*b', 'a\0b', 'a\x1fb',
    'archive', 'ARCHIVE', 'State', 'memory', 'Views', 'yagni', 'archives',
    'CON', 'con', 'NUL', 'prn', 'aux', 'COM1', 'com9', 'LPT1', 'lpt9', 'COM0', 'COM10', 'con.txt', 'nul .x', 'CONSOLE',
    null, undefined, 5, {}, [],
  ];
  for (const s of samples) assert.equal(rendererIsValidSlug(s), isValidSlug(s), JSON.stringify(s));
});

// --- trackOptions ------------------------------------------------------------

const FEATS = [
  { slug: 'old', phase: 'done' },
  { slug: 'alpha', phase: 'work' },
  { slug: 'beta', phase: null },
  { slug: 'older', phase: 'done' },
  { slug: 'gamma', phase: 'plan' },
];

test('trackOptions: no features means do not ask', () => {
  assert.equal(trackOptions([], undefined), null);
  assert.equal(trackOptions(null, undefined), null);
  assert.equal(trackOptions(undefined, { mode: 'new', since: 1 }), null);
});

test('trackOptions: features keep their order with done ones last, then New, then None', () => {
  const opts = trackOptions(FEATS, undefined);
  assert.deepEqual(
    opts.map((o) => (o.mode === 'slug' ? o.slug : o.mode)),
    ['alpha', 'beta', 'gamma', 'old', 'older', 'new', 'none']
  );
  assert.deepEqual(opts[0], { mode: 'slug', slug: 'alpha', phase: 'work', checked: false });
  assert.equal(opts[1].phase, null);
  assert.deepEqual(opts.at(-2), { mode: 'new', checked: false });
  assert.deepEqual(opts.at(-1), { mode: 'none', checked: false });
});

test('trackOptions: marks the current choice, and only that one', () => {
  const checked = (cur) => trackOptions(FEATS, cur).filter((o) => o.checked).map((o) => (o.mode === 'slug' ? o.slug : o.mode));
  assert.deepEqual(checked({ mode: 'slug', slug: 'gamma' }), ['gamma']);
  assert.deepEqual(checked({ mode: 'new', since: 5 }), ['new']);
  assert.deepEqual(checked({ mode: 'none' }), ['none']);
  assert.deepEqual(checked({ mode: 'slug', slug: 'gone' }), []);
  assert.deepEqual(checked(undefined), []);
});

test('trackOptions does not mutate its input', () => {
  const input = Object.freeze(FEATS.map((f) => Object.freeze({ ...f })));
  assert.doesNotThrow(() => trackOptions(input, undefined));
});

// --- rowPhase ------------------------------------------------------------------

const st = (phase, done, total) => ({ slug: 'foo', phase, rel: '.workflow/foo/plan.md', done, total });
// rowPhase gives the slug and the progress apart (the row ellipsizes only the
// slug); read together they are what the row shows after the label.
const text = (p) => [p.slug, p.progress].filter(Boolean).join(' ');

test('rowPhase: the slug and the progress come apart, so only the slug can be cut', () => {
  assert.deepEqual(rowPhase({ label: 'main', branch: 'main', slug: 'foo', state: st('work', 4, 9) }), { slug: 'foo', progress: 'work 4/9' });
  assert.deepEqual(rowPhase({ label: 'feat/foo', branch: 'feat/foo', slug: 'foo', state: st('work', 4, 9) }), { slug: '', progress: 'work 4/9' });
  assert.deepEqual(rowPhase({ label: 'main', branch: 'main', slug: 'foo', state: null }), { slug: '', progress: '' });
});

test('phaseProgress: phase and count of a feature state, for the row and the stage bar', () => {
  assert.equal(phaseProgress(st('work', 4, 9)), 'work 4/9');
  assert.equal(phaseProgress(st('done', 9, 9)), 'done 9/9');
  assert.equal(phaseProgress(st('brainstorm', 0, 0)), 'brainstorm');
  assert.equal(phaseProgress(st(null, 4, 9)), '4/9');
  assert.equal(phaseProgress(st(null, 0, 0)), '');
  assert.equal(phaseProgress(null), '');
});

test('isUnderDir: the dir itself or below it, any separator and case', () => {
  assert.equal(isUnderDir('C:\\wt\\foo', 'C:/wt/foo/'), true);
  assert.equal(isUnderDir('c:/WT/foo/sub', 'C:\\wt\\foo'), true);
  assert.equal(isUnderDir('C:/wt/foobar', 'C:/wt/foo'), false);
  assert.equal(isUnderDir('', 'C:/wt'), false);
  assert.equal(isUnderDir('C:/wt', ''), false);
});

test('rowPhase: nothing to show gives an empty string', () => {
  const base = { label: 'feat/foo', branch: 'feat/foo', slug: 'foo' };
  assert.equal(text(rowPhase({ ...base, state: null })), '');
  assert.equal(text(rowPhase({ ...base, state: undefined })), '');
  assert.equal(text(rowPhase({ ...base, state: st('done', 9, 9) })), '');
  assert.equal(text(rowPhase({ ...base, slug: '', state: st('work', 4, 9) })), '');
  assert.equal(text(rowPhase({ ...base, slug: undefined, state: st('work', 4, 9) })), '');
});

test('rowPhase: a branch ending with the slug leaves the slug out', () => {
  const base = { label: 'feat/foo', branch: 'feat/foo', slug: 'foo' };
  assert.equal(text(rowPhase({ ...base, state: st('work', 4, 9) })), 'work 4/9');
  assert.equal(text(rowPhase({ label: 'foo', branch: 'foo', slug: 'foo', state: st('review', 9, 9) })), 'review 9/9');
});

test('rowPhase: a branch that does not end with the slug shows it', () => {
  assert.equal(text(rowPhase({ label: 'main', branch: 'main', slug: 'foo', state: st('work', 4, 9) })), 'foo work 4/9');
  // "ends with" means the last / segment, not the last characters
  assert.equal(text(rowPhase({ label: 'feat/seafood', branch: 'feat/seafood', slug: 'food', state: st('work', 1, 3) })), 'food work 1/3');
});

test('rowPhase: no branch (workspace) or a custom label shows the slug', () => {
  assert.equal(text(rowPhase({ label: 'Claude 2', branch: undefined, slug: 'foo', state: st('work', 4, 9) })), 'foo work 4/9');
  assert.equal(text(rowPhase({ label: 'My name', branch: 'feat/foo', slug: 'foo', state: st('work', 4, 9) })), 'foo work 4/9');
});

test('rowPhase: spec only is the phase alone, a missing phase is the count alone', () => {
  assert.equal(text(rowPhase({ label: 'feat/foo', branch: 'feat/foo', slug: 'foo', state: st('brainstorm', 0, 0) })), 'brainstorm');
  assert.equal(text(rowPhase({ label: 'main', branch: 'main', slug: 'foo', state: st('brainstorm', 0, 0) })), 'foo brainstorm');
  assert.equal(text(rowPhase({ label: 'feat/foo', branch: 'feat/foo', slug: 'foo', state: st(null, 4, 9) })), '4/9');
  assert.equal(text(rowPhase({ label: 'main', branch: 'main', slug: 'foo', state: st(null, 4, 9) })), 'foo 4/9');
});

test('rowPhase: just the slug with no phase and no count is nothing', () => {
  assert.equal(text(rowPhase({ label: 'main', branch: 'main', slug: 'foo', state: st(null, 0, 0) })), '');
});
