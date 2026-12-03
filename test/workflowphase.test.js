'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  isValidSlug,
  readPhase,
  countSteps,
  listFeatures,
  featureState,
  firstFeatureSince,
} = require('../workflowphase');

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cc-wfphase-'));
}

function write(cwd, rel, content = '# x\n') {
  const file = path.join(cwd, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

// --- isValidSlug -----------------------------------------------------------

test('isValidSlug accepts plain, spaced, non-ASCII and dotted slugs', () => {
  for (const s of ['foo', 'Mijn feature é', 'v1.2-fix', 'a', 'x'.repeat(80), 'my.feature', 'archive2', 'a b']) {
    assert.equal(isValidSlug(s), true, JSON.stringify(s));
  }
});

test('isValidSlug refuses non-strings, empty and over-long slugs', () => {
  for (const s of [undefined, null, 5, {}, [], '', 'x'.repeat(81)]) {
    assert.equal(isValidSlug(s), false, JSON.stringify(s));
  }
});

test('isValidSlug refuses Windows-illegal characters and control characters', () => {
  for (const ch of ['/', '\\', '<', '>', ':', '"', '|', '?', '*', '\0', '\x01', '\x1f', '\n', '\t']) {
    assert.equal(isValidSlug(`a${ch}b`), false, JSON.stringify(ch));
  }
});

test('isValidSlug refuses leading dot, trailing dot or space and ..', () => {
  for (const s of ['.hidden', '.', '..', 'foo.', 'foo ', 'foo..', ' ']) {
    assert.equal(isValidSlug(s), false, JSON.stringify(s));
  }
});

test('isValidSlug refuses reserved names in any case', () => {
  for (const s of ['archive', 'state', 'memory', 'views', 'yagni', 'Archive', 'STATE', 'Memory', 'vIEws', 'YAGNI']) {
    assert.equal(isValidSlug(s), false, s);
  }
});

test('isValidSlug refuses Windows device names in any case, also with an extension', () => {
  const names = ['CON', 'PRN', 'AUX', 'NUL'];
  for (let i = 1; i <= 9; i++) names.push(`COM${i}`, `LPT${i}`);
  for (const n of names) {
    for (const s of [n, n.toLowerCase(), `${n}.txt`, `${n.toLowerCase()}.md`]) {
      assert.equal(isValidSlug(s), false, s);
    }
  }
  assert.equal(isValidSlug('console'), true);
  assert.equal(isValidSlug('com10'), true);
  assert.equal(isValidSlug('com0'), true);
});

// --- readPhase -------------------------------------------------------------

test('readPhase reads a plain Phase line', () => {
  assert.equal(readPhase('# T\n\nPhase: work\n\n## Steps\n'), 'work');
});

test('readPhase is case-insensitive on the key and the word', () => {
  assert.equal(readPhase('phase: REVIEW\n'), 'review');
  assert.equal(readPhase('PHASE: Plan\n'), 'plan');
});

test('readPhase accepts bold markers', () => {
  assert.equal(readPhase('# T\n**Phase:** brainstorm\n'), 'brainstorm');
  assert.equal(readPhase('**Phase:** done\n'), 'done');
});

test('readPhase strips a BOM and carriage returns', () => {
  assert.equal(readPhase('﻿Phase: work\r\n\r\n## Steps\r\n'), 'work');
  assert.equal(readPhase('# T\r\nPhase: done\r\n'), 'done');
});

test('readPhase takes the first word only', () => {
  assert.equal(readPhase('Phase: work (step 3 of 9)\n'), 'work');
  assert.equal(readPhase('Phase: plan, then work\n'), 'plan');
});

test('readPhase ignores a Phase line after the first ## heading', () => {
  assert.equal(readPhase('# T\n\n## Notes\nPhase: work\n'), null);
  assert.equal(readPhase('# T\nPhase: plan\n## Notes\nPhase: work\n'), 'plan');
});

test('readPhase returns null for unknown or missing words and non-strings', () => {
  assert.equal(readPhase('Phase: working\n'), null);
  assert.equal(readPhase('Phase: \n'), null);
  assert.equal(readPhase('Phase:\n'), null);
  assert.equal(readPhase('# no phase here\n'), null);
  assert.equal(readPhase(''), null);
  assert.equal(readPhase(undefined), null);
  assert.equal(readPhase(42), null);
});

test('readPhase does not match Phase mid-line', () => {
  assert.equal(readPhase('The Phase: work is next\n'), null);
});

// --- countSteps ------------------------------------------------------------

test('countSteps counts ticked and total checkboxes under ## Steps', () => {
  const md = ['# T', '', '## Steps', '- [x] one', '- [ ] two', '* [X] three', '* [ ] four', '- [ ] five', ''].join('\n');
  assert.deepEqual(countSteps(md), { done: 2, total: 5 });
});

test('countSteps counts indented checkboxes', () => {
  const md = '## Steps\n- [x] a\n  - [ ] b\n\t- [x] c\n      * [ ] d\n';
  assert.deepEqual(countSteps(md), { done: 2, total: 4 });
});

test('countSteps ignores checkboxes outside ## Steps and stops at the next ##', () => {
  const md = '## Success criteria\n- [x] crit\n## Steps\n- [x] a\n- [ ] b\n## Risks\n- [ ] r\n- [x] r2\n';
  assert.deepEqual(countSteps(md), { done: 1, total: 2 });
});

test('countSteps does not end at a ### heading', () => {
  const md = '## Steps\n- [x] a\n### Phase two\n- [ ] b\n#### deeper\n- [x] c\n## Log\n- [x] z\n';
  assert.deepEqual(countSteps(md), { done: 2, total: 3 });
});

test('countSteps skips code fences', () => {
  const md = ['## Steps', '- [x] a', '```md', '- [ ] fake', '## Log', '- [x] fake2', '```', '- [ ] b', '~~~', '- [x] fake3', '~~~', ''].join('\n');
  assert.deepEqual(countSteps(md), { done: 1, total: 2 });
});

test('countSteps handles CRLF and BOM, and ignores non-checkbox bullets', () => {
  const md = '﻿## Steps\r\n- [x] a\r\n- plain\r\n- [] nope\r\n- [y] nope\r\n-[x] nope\r\n- [ ] b\r\n';
  assert.deepEqual(countSteps(md), { done: 1, total: 2 });
});

test('countSteps returns zeros without a Steps section or for non-strings', () => {
  assert.deepEqual(countSteps('# T\n- [x] a\n'), { done: 0, total: 0 });
  assert.deepEqual(countSteps(''), { done: 0, total: 0 });
  assert.deepEqual(countSteps(null), { done: 0, total: 0 });
});

// --- listFeatures ----------------------------------------------------------

test('listFeatures returns [] when .workflow is missing', async () => {
  const cwd = tmp();
  assert.deepEqual(await listFeatures(cwd), []);
  assert.deepEqual(await listFeatures(path.join(cwd, 'nope')), []);
});

test('listFeatures applies the feature rule and reads each phase', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/alpha/plan.md', 'Phase: work\n## Steps\n- [ ] a\n');
  write(cwd, '.workflow/beta/spec.md', 'Phase: brainstorm\n');
  write(cwd, '.workflow/gamma/spec.md', 'Phase: done\n');
  write(cwd, '.workflow/empty/notes.md'); // no spec/plan
  write(cwd, '.workflow/.hidden/plan.md', 'Phase: work\n');
  for (const r of ['archive', 'state', 'memory', 'views', 'yagni', 'Archive', 'STATE']) {
    write(cwd, `.workflow/${r}/plan.md`, 'Phase: work\n');
  }
  write(cwd, '.workflow/rules.md', 'x');
  write(cwd, '.workflow/archive/old/plan.md', 'Phase: done\n');
  const list = await listFeatures(cwd);
  assert.deepEqual(list, [
    { slug: 'alpha', phase: 'work' },
    { slug: 'beta', phase: 'brainstorm' },
    { slug: 'gamma', phase: 'done' },
  ]);
});

test('listFeatures puts done features last and keeps the rest in name order', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/a-done/plan.md', 'Phase: done\n');
  write(cwd, '.workflow/b/plan.md', 'Phase: plan\n');
  write(cwd, '.workflow/c-done/spec.md', 'Phase: done\n');
  write(cwd, '.workflow/d/spec.md', '# no phase\n');
  const slugs = (await listFeatures(cwd)).map((f) => f.slug);
  assert.deepEqual(slugs, ['b', 'd', 'a-done', 'c-done']);
});

test('listFeatures: plan.md wins entirely for the phase', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/x/spec.md', 'Phase: brainstorm\n');
  write(cwd, '.workflow/x/plan.md', '# no phase line\n');
  assert.deepEqual(await listFeatures(cwd), [{ slug: 'x', phase: null }]);
});

test('listFeatures round-trips slugs with spaces and non-ASCII', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/Mijn feature é/plan.md', 'Phase: review\n');
  assert.deepEqual(await listFeatures(cwd), [{ slug: 'Mijn feature é', phase: 'review' }]);
  const st = await featureState(cwd, 'Mijn feature é');
  assert.equal(st.slug, 'Mijn feature é');
  assert.equal(st.rel, '.workflow/Mijn feature é/plan.md');
});

test('listFeatures skips a file over 2 MiB for the phase, never throws', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/big/plan.md', 'Phase: work\n' + 'x'.repeat(2 * 1024 * 1024 + 10));
  write(cwd, '.workflow/ok/plan.md', 'Phase: work\n');
  const list = await listFeatures(cwd);
  assert.deepEqual(
    list.find((f) => f.slug === 'ok'),
    { slug: 'ok', phase: 'work' },
  );
  const big = list.find((f) => f.slug === 'big');
  assert.ok(!big || big.phase === null);
});

test('listFeatures skips dangling links and a plain file named like a feature', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/ok/plan.md', 'Phase: work\n');
  write(cwd, '.workflow/afile', 'not a folder');
  fs.mkdirSync(path.join(cwd, '.workflow', 'linked'));
  try {
    fs.symlinkSync(path.join(cwd, 'missing.md'), path.join(cwd, '.workflow', 'linked', 'plan.md'), 'file');
  } catch {
    // symlinks may need privileges on Windows; the rest of the test still runs
  }
  try {
    fs.symlinkSync(path.join(cwd, 'nowhere'), path.join(cwd, '.workflow', 'dangling'), 'junction');
  } catch {
    // ignore
  }
  const slugs = (await listFeatures(cwd)).map((f) => f.slug);
  assert.deepEqual(slugs, ['ok']);
});

// --- featureState ----------------------------------------------------------

test('featureState reads plan.md: phase, rel and counts', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/foo/spec.md', 'Phase: brainstorm\n');
  write(cwd, '.workflow/foo/plan.md', 'Phase: work\n## Steps\n- [x] a\n- [x] b\n- [ ] c\n- [ ] d\n');
  assert.deepEqual(await featureState(cwd, 'foo'), {
    slug: 'foo',
    phase: 'work',
    rel: '.workflow/foo/plan.md',
    done: 2,
    total: 4,
  });
});

test('featureState falls back to spec.md with zero counts', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/foo/spec.md', 'Phase: brainstorm\n## Steps\n- [x] ignored?\n');
  assert.deepEqual(await featureState(cwd, 'foo'), {
    slug: 'foo',
    phase: 'brainstorm',
    rel: '.workflow/foo/spec.md',
    done: 0,
    total: 0,
  });
});

test('featureState: plan.md without a Phase line gives null phase even when spec.md has one', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/foo/spec.md', 'Phase: brainstorm\n');
  write(cwd, '.workflow/foo/plan.md', '## Steps\n- [x] a\n- [ ] b\n');
  const st = await featureState(cwd, 'foo');
  assert.equal(st.phase, null);
  assert.equal(st.done, 1);
  assert.equal(st.total, 2);
});

test('featureState returns null for invalid, missing and archived features', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/foo/plan.md', 'Phase: work\n');
  write(cwd, '.workflow/archive/gone/plan.md', 'Phase: work\n');
  write(cwd, '.workflow/state/plan.md', 'Phase: work\n');
  write(cwd, '.workflow/empty/notes.md');
  for (const s of ['..', '../foo', 'foo/../foo', 'archive', 'state', '.hidden', '', null, undefined, 'a/b', 'gone', 'missing', 'empty']) {
    assert.equal(await featureState(cwd, s), null, JSON.stringify(s));
  }
  assert.equal(await featureState(path.join(cwd, 'nope'), 'foo'), null);
  assert.equal(await featureState(undefined, 'foo'), null);
});

test('featureState on a file over 2 MiB gives no phase and zero counts, never throws', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/big/plan.md', 'Phase: work\n## Steps\n- [x] a\n' + 'x'.repeat(2 * 1024 * 1024));
  const st = await featureState(cwd, 'big');
  assert.ok(st === null || (st.phase === null && st.done === 0 && st.total === 0));
});

// --- firstFeatureSince -----------------------------------------------------

test('firstFeatureSince finds a feature created after since', async () => {
  const cwd = tmp();
  const since = Date.now();
  write(cwd, '.workflow/fresh/spec.md', 'Phase: brainstorm\n');
  assert.equal(await firstFeatureSince(cwd, since), 'fresh');
});

test('firstFeatureSince returns null when nothing was created at or after since - 2 s', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/old/plan.md', 'Phase: work\n');
  assert.equal(await firstFeatureSince(cwd, Date.now() + 60_000), null);
  assert.equal(await firstFeatureSince(path.join(cwd, 'nope'), 0), null);
  assert.equal(await firstFeatureSince(cwd, NaN), null);
  assert.equal(await firstFeatureSince(cwd, undefined), null);
});

test('firstFeatureSince uses birth time, not mtime, and the 2 s slack', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/older/plan.md');
  write(cwd, '.workflow/newer/spec.md');
  write(cwd, '.workflow/edge/spec.md');
  const since = 1_000_000;
  const births = {
    older: 10, // created long ago, only modified after since
    newer: since + 5000,
    edge: since - 2000, // exactly at the slack
  };
  const stat = async (file) => {
    const slug = path.basename(path.dirname(file));
    return { birthtimeMs: births[slug], mtimeMs: since + 99_999 };
  };
  assert.equal(await firstFeatureSince(cwd, since, stat), 'edge');
  births.edge = since - 2001; // just outside the slack
  assert.equal(await firstFeatureSince(cwd, since, stat), 'newer');
  births.newer = 10;
  assert.equal(await firstFeatureSince(cwd, since, stat), null);
});

test('firstFeatureSince picks the earliest birth among several, over both files', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/b/spec.md');
  write(cwd, '.workflow/b/plan.md');
  write(cwd, '.workflow/a/spec.md');
  write(cwd, '.workflow/c/plan.md');
  const since = 1_000_000;
  const births = {
    'a/spec.md': since + 3000,
    'b/spec.md': since - 5000, // older than the slack: ignored
    'b/plan.md': since + 1000, // counts, earliest overall
    'c/plan.md': since + 2000,
  };
  const stat = async (file) => {
    const key = `${path.basename(path.dirname(file))}/${path.basename(file)}`;
    return { birthtimeMs: births[key] };
  };
  assert.equal(await firstFeatureSince(cwd, since, stat), 'b');
});

test('firstFeatureSince ignores reserved folders and a stat that throws', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/state/plan.md');
  write(cwd, '.workflow/ok/plan.md');
  const since = 1_000_000;
  const stat = async (file) => {
    if (file.includes(`${path.sep}ok${path.sep}`)) throw new Error('EPERM');
    return { birthtimeMs: since + 1 };
  };
  assert.equal(await firstFeatureSince(cwd, since, stat), null);
});
