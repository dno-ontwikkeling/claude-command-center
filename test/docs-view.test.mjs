import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  groupDocs,
  filterDocs,
  docsSignature,
  buildFrame,
  folderLabel,
  newestDoc,
  docLabel,
  archiveKey,
} from '../renderer/docs-view.mjs';

// Same shape as docs.js listDocs: folder and archived derived from the path.
const doc = (rel, mtimeMs, size = 100) => {
  const dirs = rel.split('/').slice(0, -1);
  const archived = dirs[dirs.length - 1] === 'archive';
  if (archived) dirs.pop();
  return { rel, folder: dirs.join('/') || '.', archived, mtimeMs, size };
};

const FOLDERS = ['plans', 'reviews'];

const LIST = [
  doc('plans/alpha.md', 100),
  doc('reviews/Beta-Review.md', 300),
  doc('plans/gamma.md', 200),
  doc('reviews/delta.md', 50),
];

test('groupDocs gives the folders in config order, each newest first', () => {
  const groups = groupDocs(LIST, FOLDERS);
  assert.deepEqual(groups.map((g) => g.label), ['Plans', 'Reviews']);
  assert.deepEqual(groups.map((g) => g.folder), ['plans', 'reviews']);
  assert.deepEqual(groups.map((g) => g.archived), [false, false]);
  assert.deepEqual(groups[0].docs.map((d) => d.rel), ['plans/gamma.md', 'plans/alpha.md']);
  assert.deepEqual(groups[1].docs.map((d) => d.rel), ['reviews/Beta-Review.md', 'reviews/delta.md']);
  assert.deepEqual(groupDocs(LIST, ['reviews', 'plans']).map((g) => g.folder), ['reviews', 'plans']);
});

test('groupDocs puts each folder\'s Archived group right after it', () => {
  const list = [...LIST, doc('plans/archive/old.md', 999), doc('README.md', 5), doc('archive/RELEASE.md', 1)];
  const groups = groupDocs(list, ['plans', 'reviews', '.']);
  assert.deepEqual(
    groups.map((g) => [g.label, g.folder, g.archived]),
    [
      ['Plans', 'plans', false],
      ['Archived', 'plans', true],
      ['Reviews', 'reviews', false],
      ['Root', '.', false],
      ['Archived', '.', true],
    ],
  );
  assert.deepEqual(groups[1].docs.map((d) => d.rel), ['plans/archive/old.md']);
});

test('groupDocs omits empty groups', () => {
  const groups = groupDocs([doc('reviews/only.md', 1)], FOLDERS);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, 'Reviews');
  assert.deepEqual(groupDocs([], FOLDERS), []);
});

test('groupDocs does not mutate its input', () => {
  const input = [doc('plans/a.md', 1), doc('plans/b.md', 2)];
  groupDocs(input, FOLDERS);
  assert.deepEqual(input.map((d) => d.rel), ['plans/a.md', 'plans/b.md']);
});

test('folderLabel names the root and capitalizes folders', () => {
  assert.equal(folderLabel('.'), 'Root');
  assert.equal(folderLabel('plans'), 'Plans');
  assert.equal(folderLabel('docs/api'), 'Docs/api');
});

test('newestDoc picks the newest non-archived doc', () => {
  const list = [doc('plans/archive/newest.md', 900), ...LIST];
  assert.equal(newestDoc(list).rel, 'reviews/Beta-Review.md');
  assert.equal(newestDoc([doc('plans/archive/only.md', 1)]), null);
  assert.equal(newestDoc([]), null);
});

test('docsSignature changes when a doc moves into or out of archive', () => {
  const base = docsSignature(LIST);
  const flipped = LIST.map((d, i) => (i === 0 ? { ...d, archived: true } : d));
  assert.notEqual(docsSignature(flipped), base);
});

test('filterDocs matches the file name case-insensitively', () => {
  assert.deepEqual(filterDocs(LIST, 'BETA').map((d) => d.rel), ['reviews/Beta-Review.md']);
  assert.deepEqual(filterDocs(LIST, 'ALPHA').map((d) => d.rel), ['plans/alpha.md']);
});

test('filterDocs matches only the file name, not the folder', () => {
  assert.deepEqual(filterDocs(LIST, 'plans'), []);
  assert.deepEqual(filterDocs(LIST, 'reviews'), []);
});

test('filterDocs returns the whole list for an empty or blank query', () => {
  assert.deepEqual(filterDocs(LIST, ''), LIST);
  assert.deepEqual(filterDocs(LIST, '   '), LIST);
});

test('docsSignature is equal for equal lists', () => {
  assert.equal(docsSignature(LIST), docsSignature(LIST.map((d) => ({ ...d }))));
  assert.equal(typeof docsSignature(LIST), 'string');
});

test('docsSignature changes when path, mtime or size changes', () => {
  const base = docsSignature(LIST);
  const change = (i, patch) => LIST.map((d, j) => (j === i ? { ...d, ...patch } : d));
  assert.notEqual(docsSignature(change(0, { rel: 'plans/alpha2.md' })), base);
  assert.notEqual(docsSignature(change(0, { mtimeMs: 101 })), base);
  assert.notEqual(docsSignature(change(0, { size: 101 })), base);
});

test('docsSignature changes when a file is added or removed', () => {
  const base = docsSignature(LIST);
  assert.notEqual(docsSignature([...LIST, doc('plans/new.md', 400)]), base);
  assert.notEqual(docsSignature(LIST.slice(1)), base);
});

const TOKENS = { '--bg': '#ffffff', '--fg': '#111111' };

test('buildFrame returns a full document starting with a doctype', () => {
  const out = buildFrame('<h1>Hi</h1>', TOKENS);
  assert.ok(out.startsWith('<!doctype html>'));
  assert.ok(out.includes('<body>'));
});

test('buildFrame includes the locked-down CSP meta tag', () => {
  const out = buildFrame('<p>x</p>', TOKENS);
  assert.ok(
    out.includes(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">`,
    ),
  );
});

test('buildFrame emits theme tokens as CSS variables in :root and uses them', () => {
  const out = buildFrame('<p>x</p>', TOKENS);
  assert.match(out, /:root\s*\{[^}]*--bg:\s*#ffffff;/);
  assert.match(out, /:root\s*\{[^}]*--fg:\s*#111111;/);
  assert.match(out, /var\(--bg\)/);
  assert.match(out, /var\(--fg\)/);
});

test('buildFrame leaves the body html untouched and unescaped', () => {
  const html = '<h1 id="a">Tom &amp; <em>Jerry</em></h1>\n<pre>if (a < b) {}</pre>';
  const out = buildFrame(html, TOKENS);
  assert.ok(out.includes(`<body>${html}</body>`) || out.includes(html));
  const bodyStart = out.indexOf('<body>');
  assert.ok(out.indexOf(html) > bodyStart);
});

test('buildFrame sanitizes token values that try to break out of the style block', () => {
  const evil = { '--bg': '#fff</style><script>alert(1)</script>', '--fg': 'red; } body { display:none' };
  const out = buildFrame('<p>x</p>', evil);
  assert.ok(!out.includes('</style><script>'));
  assert.ok(!out.includes('<script>alert(1)'));
  // the only closing style tag is the one the frame itself emits
  assert.equal(out.split('</style>').length - 1, 1);
  const root = out.match(/:root\s*\{([^}]*)\}/);
  assert.ok(root, ':root rule must be a single well-formed block');
  assert.ok(!root[1].includes('body'));
});

test('buildFrame sanitizes the injected value when a token contains </style>', () => {
  const out = buildFrame('<p>x</p>', { '--bg': '</style>' });
  assert.equal(out.split('</style>').length - 1, 1);
});

test('buildFrame opens every link in a new window, so clicks never navigate the frame', () => {
  const out = buildFrame('<a href="https://example.com">x</a>', TOKENS);
  const head = out.slice(0, out.indexOf('</head>'));
  assert.ok(head.includes('<base target="_blank">'), 'base target must sit in <head>, before any doc html');
});

// ---- workflow features: the `.workflow/*` token ----

const WF = ['.workflow/*'];

// listDocs puts an archived feature doc under .workflow/archive/<slug>/ with folder .workflow/<slug>.
const wf = (slug, file, mtimeMs, archived = false) => ({
  rel: archived ? `.workflow/archive/${slug}/${file}` : `.workflow/${slug}/${file}`,
  folder: `.workflow/${slug}`,
  archived,
  mtimeMs,
  size: 100,
});

const WF_LIST = [
  wf('old-one', 'plan.md', 100),
  wf('new-one', 'spec.md', 500),
  wf('new-one', 'plan.md', 300),
  wf('mid-one', 'plan.md', 400),
  wf('gone', 'plan.md', 900, true),
  wf('alpha', 'spec.md', 50, true),
];

test('groupDocs gives one group per feature, newest first, then one Archived section', () => {
  const groups = groupDocs(WF_LIST, WF);
  assert.deepEqual(
    groups.map((g) => [g.label, g.archived]),
    [
      ['new-one', false],
      ['mid-one', false],
      ['old-one', false],
      ['Archived', true],
    ],
  );
  assert.deepEqual(groups[0].docs.map((d) => d.rel), ['.workflow/new-one/spec.md', '.workflow/new-one/plan.md']);
  assert.deepEqual(groups[0].folder, '.workflow/new-one');
});

test('groupDocs lists archived features as <slug>/<file>, newest first', () => {
  const arch = groupDocs(WF_LIST, WF).at(-1);
  assert.deepEqual(arch.docs.map(docLabel), ['gone/plan.md', 'alpha/spec.md']);
});

test('groupDocs shows an Archived section even when only archived features exist', () => {
  const groups = groupDocs([wf('x', 'plan.md', 1, true)], WF);
  assert.deepEqual(groups.map((g) => [g.label, g.archived]), [['Archived', true]]);
});

test('groupDocs keeps custom folders as before, with the token block at its own position', () => {
  const list = [...LIST, ...WF_LIST];
  const groups = groupDocs(list, ['plans', '.workflow/*', 'reviews']);
  assert.deepEqual(
    groups.map((g) => g.label),
    ['Plans', 'new-one', 'mid-one', 'old-one', 'Archived', 'Reviews'],
  );
  // custom folders alone: identical to before
  assert.deepEqual(groupDocs(LIST, FOLDERS).map((g) => g.label), ['Plans', 'Reviews']);
});

test('groupDocs ignores feature docs when the token is not configured', () => {
  assert.deepEqual(groupDocs(WF_LIST, FOLDERS), []);
});

test('docLabel is <slug>/<file> for feature docs and the file name otherwise', () => {
  assert.equal(docLabel(wf('foo', 'plan.md', 1)), 'foo/plan.md');
  assert.equal(docLabel(wf('foo', 'plan.md', 1, true)), 'foo/plan.md');
  assert.equal(docLabel(doc('plans/alpha.md', 1)), 'alpha.md');
  assert.equal(docLabel(doc('plans/archive/old.md', 1)), 'old.md');
  assert.equal(docLabel(doc('README.md', 1)), 'README.md');
});

test('archiveKey is the token for feature docs and the folder otherwise', () => {
  assert.equal(archiveKey(wf('foo', 'plan.md', 1, true)), '.workflow/*');
  assert.equal(archiveKey(doc('plans/archive/old.md', 1)), 'plans');
  const arch = groupDocs(WF_LIST, WF).at(-1);
  assert.equal(archiveKey(arch.docs[0]), arch.folder);
});

test('filterDocs finds feature docs by slug, archived ones included', () => {
  const list = [...LIST, ...WF_LIST];
  assert.deepEqual(filterDocs(list, 'NEW-one').map((d) => d.rel), ['.workflow/new-one/spec.md', '.workflow/new-one/plan.md']);
  assert.deepEqual(filterDocs(list, 'gone').map((d) => d.rel), ['.workflow/archive/gone/plan.md']);
  assert.deepEqual(filterDocs(list, 'gone/pl').map((d) => d.rel), ['.workflow/archive/gone/plan.md']);
  assert.deepEqual(filterDocs(list, 'alpha/').map((d) => d.rel), ['.workflow/archive/alpha/spec.md']);
});

test('filterDocs still matches only the file name outside .workflow', () => {
  const list = [...LIST, ...WF_LIST];
  assert.deepEqual(filterDocs(list, 'plans/alpha'), []);
  assert.deepEqual(filterDocs(list, 'alpha.md').map((d) => d.rel), ['plans/alpha.md']);
});
