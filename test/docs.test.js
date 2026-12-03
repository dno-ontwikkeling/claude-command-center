'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  listDocs,
  readDoc,
  resolveDoc,
  archiveDoc,
  restoreDoc,
  docAction,
  normalizeFolders,
  normalizeExts,
  DEFAULT_FOLDERS,
  DEFAULT_EXTS,
  docConfigFor,
  withDocConfig,
} = require('../docs');

const cfg = (folders, exts = DEFAULT_EXTS) => ({ folders, exts });
// The pre-.workflow default: a project with these as custom folders must behave as before.
const LEGACY = cfg(['plans', 'reviews']);

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cc-docs-'));
}

function write(cwd, rel, content, mtimeSec) {
  const file = path.join(cwd, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  if (mtimeSec !== undefined) fs.utimesSync(file, mtimeSec, mtimeSec);
  return file;
}

// --- normalizeFolders -------------------------------------------------------

test('normalizeFolders: keeps plain relative folders and the root', () => {
  assert.deepEqual(normalizeFolders(['plans', 'docs/api', '.']), { ok: true, folders: ['plans', 'docs/api', '.'] });
});

test('normalizeFolders: normalizes separators, trailing slashes, ./ and blank', () => {
  assert.deepEqual(normalizeFolders(['docs\\api', 'plans/', './reviews', '  ', '']).folders, [
    'docs/api',
    'plans',
    'reviews',
    '.',
  ]);
});

test('normalizeFolders: rejects anything that leaves the project', () => {
  for (const bad of ['..', 'a/../b', '../x', 'plans/./x', 'C:\\x', 'c:x', '/abs', '\\\\srv\\share', 'a\0b', 'a//b']) {
    const res = normalizeFolders([bad]);
    assert.equal(res.ok, false, JSON.stringify(bad));
    assert.equal(typeof res.error, 'string');
  }
});

test('normalizeFolders: rejects archive folders, which are listed automatically', () => {
  for (const bad of ['archive', 'plans/archive', 'Plans/Archive']) {
    assert.equal(normalizeFolders([bad]).ok, false, bad);
  }
  assert.equal(normalizeFolders(['archives', 'archive-old']).ok, true);
});

test('normalizeFolders: dedupes case-insensitively, keeping the first spelling', () => {
  assert.deepEqual(normalizeFolders(['Plans', 'plans', 'docs\\API', 'docs/api']).folders, ['Plans', 'docs/API']);
});

test('normalizeFolders: caps the list at 20 folders', () => {
  const twenty = Array.from({ length: 20 }, (_, i) => `f${i}`);
  assert.equal(normalizeFolders(twenty).ok, true);
  assert.equal(normalizeFolders([...twenty, 'f20']).ok, false);
});

test('normalizeFolders: empty list means the defaults', () => {
  assert.deepEqual(DEFAULT_FOLDERS, ['.workflow/*']);
  const res = normalizeFolders([]);
  assert.deepEqual(res, { ok: true, folders: ['.workflow/*'] });
  res.folders.push('x');
  assert.deepEqual(DEFAULT_FOLDERS, ['.workflow/*'], 'returned list must be a copy');
});

test('normalizeFolders: accepts the .workflow/* token, alone or with other folders', () => {
  assert.deepEqual(normalizeFolders(['.workflow/*']), { ok: true, folders: ['.workflow/*'] });
  assert.deepEqual(normalizeFolders(['plans', '.workflow/*', 'docs']).folders, ['plans', '.workflow/*', 'docs']);
  assert.deepEqual(normalizeFolders(['.workflow\\*', './.workflow/*/', '.Workflow/*']).folders, ['.workflow/*']);
});

test('normalizeFolders: rejects every other * pattern', () => {
  for (const bad of ['*', 'plans/*', '.workflow/**', '.workflow/*/x', '.workflow/*x', '*.md', 'a/*/b', '*/*']) {
    const res = normalizeFolders([bad]);
    assert.equal(res.ok, false, bad);
    assert.equal(typeof res.error, 'string');
  }
});

test('normalizeFolders: rejects .workflow and .workflow/<x> entries alongside the token', () => {
  for (const list of [
    ['.workflow/*', '.workflow/foo'],
    ['.workflow/foo', '.workflow/*'],
    ['.workflow/*', '.workflow'],
    ['.workflow', '.workflow/*'],
    ['plans', '.workflow/*', '.Workflow/Foo'],
  ]) {
    assert.equal(normalizeFolders(list).ok, false, JSON.stringify(list));
  }
  // without the token they stay plain folders
  assert.deepEqual(normalizeFolders(['.workflow', '.workflow/foo']).folders, ['.workflow', '.workflow/foo']);
});

test('normalizeFolders: rejects non-arrays and non-string entries', () => {
  for (const bad of [undefined, null, 'plans', {}, [1], [null]]) {
    assert.equal(normalizeFolders(bad).ok, false, JSON.stringify(bad));
  }
});

// --- normalizeExts ----------------------------------------------------------

test('normalizeExts: accepts supported types with or without the dot, any case, in a fixed order', () => {
  assert.deepEqual(normalizeExts(['TXT', '.md']), { ok: true, exts: ['.md', '.txt'] });
  assert.deepEqual(normalizeExts(['.html', 'html', ' .Md ']), { ok: true, exts: ['.md', '.html'] });
});

test('normalizeExts: rejects unsupported types, an empty list and bad input', () => {
  for (const bad of [['.js'], ['.md', 'exe'], [], [''], undefined, '.md', [1]]) {
    const res = normalizeExts(bad);
    assert.equal(res.ok, false, JSON.stringify(bad));
    assert.equal(typeof res.error, 'string');
  }
});

// --- docConfigFor / withDocConfig -------------------------------------------

const PROJ = path.resolve('/work/app');
const OTHER = path.resolve('/work/lib');
const DEFAULTS = { folders: ['.workflow/*'], exts: ['.md', '.html'] };

test('docConfigFor: a record without config, or no record, gives the defaults', () => {
  assert.deepEqual(docConfigFor([{ dir: PROJ, name: 'app' }], PROJ), { ...DEFAULTS, invalid: false });
  assert.deepEqual(docConfigFor([], PROJ), { ...DEFAULTS, invalid: false });
});

test('docConfigFor: returns the stored folders and file types of the matching record', () => {
  const records = [
    { dir: OTHER, name: 'lib', docFolders: ['notes'], docExts: ['.txt'] },
    { dir: PROJ, name: 'app', docFolders: ['docs', '.'], docExts: ['.md', '.txt'] },
  ];
  assert.deepEqual(docConfigFor(records, PROJ), { folders: ['docs', '.'], exts: ['.md', '.txt'], invalid: false });
});

test('docConfigFor: a corrupt stored value falls back to its default and is flagged', () => {
  for (const bad of [['../..'], 'plans', [42], ['archive']]) {
    const res = docConfigFor([{ dir: PROJ, name: 'app', docFolders: bad, docExts: ['.txt'] }], PROJ);
    assert.deepEqual(res, { folders: ['.workflow/*'], exts: ['.txt'], invalid: true }, JSON.stringify(bad));
  }
  for (const bad of [['.js'], [], '.md']) {
    const res = docConfigFor([{ dir: PROJ, name: 'app', docFolders: ['docs'], docExts: bad }], PROJ);
    assert.deepEqual(res, { folders: ['docs'], exts: ['.md', '.html'], invalid: true }, JSON.stringify(bad));
  }
});

test('docConfigFor: matches a dir spelled with other separators (and case on Windows)', () => {
  const records = [{ dir: PROJ, name: 'app', docFolders: ['docs'] }];
  assert.deepEqual(docConfigFor(records, PROJ.split(path.sep).join('/')).folders, ['docs']);
  if (process.platform === 'win32') assert.deepEqual(docConfigFor(records, PROJ.toUpperCase()).folders, ['docs']);
});

test('withDocConfig: sets the fields on the matching record only and leaves the input untouched', () => {
  const records = [
    { dir: OTHER, name: 'lib' },
    { dir: PROJ, name: 'app' },
  ];
  const snapshot = JSON.stringify(records);
  const res = withDocConfig(records, PROJ, { folders: ['docs', '.'], exts: ['.md', '.txt'] });
  assert.equal(res.ok, true);
  assert.deepEqual(res.records, [
    { dir: OTHER, name: 'lib' },
    { dir: PROJ, name: 'app', docFolders: ['docs', '.'], docExts: ['.md', '.txt'] },
  ]);
  assert.equal(JSON.stringify(records), snapshot);
  assert.strictEqual(res.records[0], records[0], 'untouched records are reused');
});

test('withDocConfig: saving a default removes its field', () => {
  const rec = { dir: PROJ, name: 'app', docFolders: ['docs'], docExts: ['.txt'] };
  assert.deepEqual(withDocConfig([rec], PROJ, DEFAULTS).records, [{ dir: PROJ, name: 'app' }]);
  assert.deepEqual(withDocConfig([rec], PROJ, { folders: ['docs'], exts: ['.md', '.html'] }).records, [
    { dir: PROJ, name: 'app', docFolders: ['docs'] },
  ]);
  assert.deepEqual(withDocConfig([rec], PROJ, { folders: ['.workflow/*'], exts: ['.txt'] }).records, [
    { dir: PROJ, name: 'app', docExts: ['.txt'] },
  ]);
});

test('withDocConfig: saving the overlay unchanged on a default project leaves the record byte-identical', () => {
  const records = [{ dir: PROJ, name: 'app' }];
  const before = JSON.stringify(records);
  const { folders, exts } = docConfigFor(records, PROJ);
  const res = withDocConfig(records, PROJ, { folders: normalizeFolders(folders).folders, exts: normalizeExts(exts).exts });
  assert.equal(JSON.stringify(res.records), before);
});

test('docConfigFor: a project that stored the old plans/reviews list keeps it', () => {
  const records = [{ dir: PROJ, name: 'app', docFolders: ['plans', 'reviews'] }];
  assert.deepEqual(docConfigFor(records, PROJ).folders, ['plans', 'reviews']);
  const res = withDocConfig(records, PROJ, { folders: ['plans', 'reviews'], exts: ['.md', '.html'] });
  assert.deepEqual(res.records, records);
});

test('withDocConfig: an unknown dir is an error', () => {
  const res = withDocConfig([{ dir: OTHER, name: 'lib' }], PROJ, { folders: ['docs'], exts: ['.md'] });
  assert.equal(res.ok, false);
  assert.equal(typeof res.error, 'string');
});

test('cleanup: removing a project record drops its config; re-adding starts on the defaults', () => {
  const both = [{ dir: PROJ, name: 'app' }, { dir: OTHER, name: 'lib' }];
  const saved = withDocConfig(both, PROJ, { folders: ['docs'], exts: ['.txt'] }).records;
  // same filter as the projects:remove / workspaces:remove handlers in main.js
  const removed = saved.filter((p) => p.dir !== PROJ);
  assert.ok(!/docFolders|docExts/.test(JSON.stringify(removed)), 'nothing left behind');
  assert.deepEqual(docConfigFor(removed, PROJ), { ...DEFAULTS, invalid: false });
  const readded = [...removed, { dir: PROJ, name: 'app' }];
  assert.deepEqual(docConfigFor(readded, PROJ), { ...DEFAULTS, invalid: false });
});

test('cleanup: the same holds for a workspace-shaped record', () => {
  const ws = { dir: PROJ, name: 'scratch', created: 1 };
  const saved = withDocConfig([ws], PROJ, { folders: ['.'], exts: ['.md'] }).records;
  assert.deepEqual(docConfigFor(saved, PROJ).folders, ['.']);
  assert.deepEqual(docConfigFor(saved.filter((w) => w.dir !== PROJ), PROJ), { ...DEFAULTS, invalid: false });
});

// --- listDocs ---------------------------------------------------------------

test('listDocs: returns [] when plans/ and reviews/ are missing', async () => {
  const cwd = tmp();
  assert.deepEqual(await listDocs(cwd, LEGACY), []);
  assert.deepEqual(await listDocs(cwd), [], 'no .workflow/ either');
});

test('listDocs: lists .md and .html from plans/ and reviews/ with rel, folder, archived, mtimeMs, size', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', '# A', 1000);
  write(cwd, 'reviews/b.html', '<p>b</p>', 2000);
  const list = await listDocs(cwd, LEGACY);
  assert.equal(list.length, 2);
  const a = list.find((d) => d.rel === 'plans/a.md');
  const b = list.find((d) => d.rel === 'reviews/b.html');
  assert.ok(a, 'plans/a.md listed');
  assert.ok(b, 'reviews/b.html listed');
  assert.equal(a.folder, 'plans');
  assert.equal(b.folder, 'reviews');
  assert.equal(a.archived, false);
  assert.equal(b.archived, false);
  assert.equal(a.size, 3);
  assert.equal(b.size, 8);
  assert.equal(a.mtimeMs, 1000 * 1000);
  assert.equal(b.mtimeMs, 2000 * 1000);
});

test('listDocs: sorted newest first across both folders', async () => {
  const cwd = tmp();
  write(cwd, 'plans/old.md', 'x', 1000);
  write(cwd, 'reviews/newest.html', 'x', 3000);
  write(cwd, 'plans/mid.md', 'x', 2000);
  const list = await listDocs(cwd, LEGACY);
  assert.deepEqual(
    list.map((d) => d.rel),
    ['reviews/newest.html', 'plans/mid.md', 'plans/old.md'],
  );
});

test('listDocs: ignores other extensions and folders', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', 'x', 1000);
  write(cwd, 'plans/notes.txt', 'x', 1000);
  write(cwd, 'plans/script.js', 'x', 1000);
  write(cwd, 'reviews/r.html', 'x', 1000);
  write(cwd, 'other/c.md', 'x', 1000);
  write(cwd, 'root.md', 'x', 1000);
  const list = await listDocs(cwd, LEGACY);
  assert.deepEqual(list.map((d) => d.rel).sort(), ['plans/a.md', 'reviews/r.html']);
});

test('listDocs: lists only the configured file types', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', 'x', 2000);
  write(cwd, 'plans/notes.TXT', 'x', 1000);
  write(cwd, 'plans/r.html', 'x', 1000);
  assert.deepEqual(
    (await listDocs(cwd, cfg(['plans'], ['.md', '.txt']))).map((d) => d.rel).sort(),
    ['plans/a.md', 'plans/notes.TXT'],
  );
  assert.deepEqual((await listDocs(cwd, cfg(['plans'], ['.txt']))).map((d) => d.rel), ['plans/notes.TXT']);
});

test('listDocs: works when only one of the folders exists', async () => {
  const cwd = tmp();
  write(cwd, 'reviews/only.md', '# only', 1000);
  const list = await listDocs(cwd, LEGACY);
  assert.deepEqual(list.map((d) => d.rel), ['reviews/only.md']);
  assert.equal(list[0].folder, 'reviews');
});

test('listDocs: includes each folder\'s archive/ as archived entries', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', 'x', 2000);
  write(cwd, 'plans/archive/old.md', 'x', 1000);
  write(cwd, 'plans/archive/nested/deep.md', 'x', 1000);
  write(cwd, 'plans/sub/skip.md', 'x', 1000);
  const list = await listDocs(cwd, LEGACY);
  assert.deepEqual(
    list.map(({ rel, folder, archived }) => ({ rel, folder, archived })),
    [
      { rel: 'plans/a.md', folder: 'plans', archived: false },
      { rel: 'plans/archive/old.md', folder: 'plans', archived: true },
    ],
  );
});

test('listDocs: "." lists only root files, its archive/ included', async () => {
  const cwd = tmp();
  write(cwd, 'README.md', 'x', 3000);
  write(cwd, 'DESIGN.html', 'x', 2000);
  write(cwd, 'archive/old.md', 'x', 1000);
  write(cwd, 'plans/a.md', 'x', 1000);
  write(cwd, 'node_modules/pkg/README.md', 'x', 1000);
  const list = await listDocs(cwd, cfg(['.']));
  assert.deepEqual(
    list.map(({ rel, folder, archived }) => ({ rel, folder, archived })),
    [
      { rel: 'README.md', folder: '.', archived: false },
      { rel: 'DESIGN.html', folder: '.', archived: false },
      { rel: 'archive/old.md', folder: '.', archived: true },
    ],
  );
});

test('listDocs: configured folders, nested ones and missing ones', async () => {
  const cwd = tmp();
  write(cwd, 'docs/guide.md', 'x', 2000);
  write(cwd, 'docs/api/ref.md', 'x', 1000);
  write(cwd, 'plans/a.md', 'x', 1000);
  const list = await listDocs(cwd, cfg(['docs', 'docs/api', 'missing']));
  assert.deepEqual(list.map((d) => [d.rel, d.folder]), [
    ['docs/guide.md', 'docs'],
    ['docs/api/ref.md', 'docs/api'],
  ]);
});

test('listDocs: caps a folder at 500 entries', async () => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'plans'));
  for (let i = 0; i < 501; i++) fs.writeFileSync(path.join(cwd, 'plans', `p${i}.md`), 'x');
  const list = await listDocs(cwd, LEGACY);
  assert.equal(list.length, 500);
});

// --- listDocs: the .workflow/* token ----------------------------------------

const rels = (list) => list.map((d) => d.rel);

test('listDocs: the default expands .workflow/* into one folder per feature', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/foo/plan.md', 'x', 2000);
  write(cwd, '.workflow/foo/spec.md', 'x', 1000);
  write(cwd, '.workflow/bar/spec.md', 'x', 3000);
  write(cwd, 'plans/old.md', 'x', 4000);
  const list = await listDocs(cwd);
  assert.deepEqual(
    list.map(({ rel, folder, archived }) => ({ rel, folder, archived })),
    [
      { rel: '.workflow/bar/spec.md', folder: '.workflow/bar', archived: false },
      { rel: '.workflow/foo/plan.md', folder: '.workflow/foo', archived: false },
      { rel: '.workflow/foo/spec.md', folder: '.workflow/foo', archived: false },
    ],
  );
  assert.equal(list[1].size, 1);
  assert.equal(list[1].mtimeMs, 2000 * 1000);
});

test('listDocs: only feature folders count (reserved names, dot-folders, no spec/plan, root files)', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/ok/plan.md', 'x', 1000);
  write(cwd, '.workflow/only-spec/spec.md', 'x', 1000);
  write(cwd, '.workflow/only-spec/notes.md', 'x', 1000);
  for (const reserved of ['state', 'memory', 'views', 'yagni', 'Memory', 'YAGNI']) {
    write(cwd, `.workflow/${reserved}/plan.md`, 'x', 1000);
    write(cwd, `.workflow/${reserved}/spec.md`, 'x', 1000);
  }
  write(cwd, '.workflow/.hidden/plan.md', 'x', 1000);
  write(cwd, '.workflow/nofiles/notes.md', 'x', 1000);
  write(cwd, '.workflow/empty/readme.md', 'x', 1000);
  write(cwd, '.workflow/rules.md', 'x', 1000);
  write(cwd, '.workflow/plan.md', 'x', 1000);
  const list = await listDocs(cwd);
  assert.deepEqual(rels(list).sort(), [
    '.workflow/ok/plan.md',
    '.workflow/only-spec/notes.md',
    '.workflow/only-spec/spec.md',
  ]);
  assert.ok(list.every((d) => d.archived === false));
});

test('listDocs: .workflow/archive/<slug>/* is listed as archived under the feature folder', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/live/plan.md', 'x', 3000);
  write(cwd, '.workflow/archive/old/plan.md', 'x', 2000);
  write(cwd, '.workflow/archive/old/spec.md', 'x', 1000);
  write(cwd, '.workflow/archive/old/sub/deep.md', 'x', 1000);
  write(cwd, '.workflow/archive/loose.md', 'x', 1000);
  write(cwd, '.workflow/archive/.hid/plan.md', 'x', 1000);
  write(cwd, '.workflow/live/archive/inner.md', 'x', 1000);
  const list = await listDocs(cwd);
  assert.deepEqual(
    list.map(({ rel, folder, archived }) => ({ rel, folder, archived })),
    [
      { rel: '.workflow/live/plan.md', folder: '.workflow/live', archived: false },
      { rel: '.workflow/archive/old/plan.md', folder: '.workflow/old', archived: true },
      { rel: '.workflow/archive/old/spec.md', folder: '.workflow/old', archived: true },
    ],
  );
});

test('listDocs: slugs with spaces, dots and non-ASCII are features', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/Mijn feature é/plan.md', 'x', 1000);
  write(cwd, '.workflow/v1.2-fix (2)/spec.md', 'x', 2000);
  assert.deepEqual(rels(await listDocs(cwd)), ['.workflow/v1.2-fix (2)/spec.md', '.workflow/Mijn feature é/plan.md']);
});

test('listDocs: honours the configured file types for feature docs', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/foo/plan.md', 'x', 2000);
  write(cwd, '.workflow/foo/plan.html', 'x', 1000);
  assert.deepEqual(rels(await listDocs(cwd, cfg(['.workflow/*'], ['.html']))), ['.workflow/foo/plan.html']);
});

test('listDocs: a token missing from the folders lists no features', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/foo/plan.md', 'x', 2000);
  write(cwd, 'plans/a.md', 'x', 1000);
  assert.deepEqual(rels(await listDocs(cwd, LEGACY)), ['plans/a.md']);
  assert.deepEqual(rels(await listDocs(cwd, cfg(['plans', '.workflow/*']))).sort(), [
    '.workflow/foo/plan.md',
    'plans/a.md',
  ]);
});

test('listDocs: returns the newest 1000, sorting before the cap', async () => {
  const cwd = tmp();
  // 3 features x 400 files = 1200; the newest files sit in the last directory
  for (const [slug, offset] of [['a', 0], ['b', 400], ['c', 800]]) {
    const dir = path.join(cwd, '.workflow', slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'plan.md'), 'x');
    for (let i = 0; i < 400; i++) {
      const f = path.join(dir, i === 0 ? 'plan.md' : `d${i}.md`);
      fs.writeFileSync(f, 'x');
      fs.utimesSync(f, 1000 + offset + i, 1000 + offset + i);
    }
  }
  const list = await listDocs(cwd);
  assert.equal(list.length, 1000);
  assert.equal(Math.min(...list.map((d) => d.mtimeMs)), (1000 + 200) * 1000, 'the 200 oldest are dropped');
  assert.equal(list[0].mtimeMs, (1000 + 1199) * 1000);
  assert.equal(list.filter((d) => d.folder === '.workflow/c').length, 400);
});

test('listDocs: custom folders list exactly what they did before, .workflow/ ignored', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', 'x', 2000);
  write(cwd, 'plans/archive/b.md', 'x', 1000);
  write(cwd, '.workflow/foo/plan.md', 'x', 3000);
  write(cwd, '.workflow/archive/old/plan.md', 'x', 3000);
  assert.deepEqual(rels(await listDocs(cwd, cfg(['plans']))), ['plans/a.md', 'plans/archive/b.md']);
});

// --- readDoc: success -------------------------------------------------------

test('readDoc: renders markdown to html', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', '# Title\n\n- one\n- two\n');
  const res = await readDoc(cwd, LEGACY, 'plans/a.md');
  assert.equal(res.ok, true);
  assert.match(res.html, /<h1[^>]*>Title<\/h1>/);
  assert.match(res.html, /<li>one<\/li>/);
});

test('readDoc: passes html through unchanged', async () => {
  const cwd = tmp();
  const html = '<!doctype html><html><body><h2 id="x">Hi</h2></body></html>';
  write(cwd, 'reviews/r.html', html);
  const res = await readDoc(cwd, LEGACY, 'reviews/r.html');
  assert.equal(res.ok, true);
  assert.equal(res.html, html);
});

test('readDoc: shows plain text escaped in a wrapping <pre> when .txt is configured', async () => {
  const cwd = tmp();
  write(cwd, 'plans/n.txt', 'a <b> & "c"\n# not a heading');
  const res = await readDoc(cwd, cfg(['plans'], ['.txt']), 'plans/n.txt');
  assert.deepEqual(res, {
    ok: true,
    html: '<pre class="plain">a &lt;b&gt; &amp; &quot;c&quot;\n# not a heading</pre>',
  });
  await assertRejected(cwd, 'plans/n.txt');
});

test('readDoc: a type that is not configured is rejected', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', '# a');
  await assertRejected(cwd, 'plans/a.md', cfg(['plans'], ['.txt']));
});

// --- readDoc: rejections ----------------------------------------------------

async function assertRejected(cwd, rel, config = LEGACY) {
  let res;
  await assert.doesNotReject(async () => {
    res = await readDoc(cwd, config, rel);
  });
  assert.equal(res.ok, false, `expected ${JSON.stringify(rel)} to be rejected`);
  assert.equal(typeof res.error, 'string');
  assert.ok(res.error.length > 0);
  assert.equal(res.html, undefined);
}

test('readDoc: rejects .. traversal', async () => {
  const cwd = tmp();
  write(cwd, 'secret.md', '# secret');
  write(cwd, 'plans/a.md', '# a');
  await assertRejected(cwd, '../secret.md');
  await assertRejected(cwd, 'plans/../secret.md');
  await assertRejected(cwd, 'plans/../../secret.md');
  await assertRejected(cwd, 'plans\\..\\secret.md');
});

test('readDoc: rejects absolute paths', async () => {
  const cwd = tmp();
  const abs = write(cwd, 'plans/a.md', '# a');
  await assertRejected(cwd, abs);
  await assertRejected(cwd, '/plans/a.md');
});

test('readDoc: rejects other extensions', async () => {
  const cwd = tmp();
  write(cwd, 'plans/notes.txt', 'text');
  write(cwd, 'plans/app.js', 'alert(1)');
  write(cwd, 'plans/noext', 'x');
  await assertRejected(cwd, 'plans/notes.txt');
  await assertRejected(cwd, 'plans/app.js');
  await assertRejected(cwd, 'plans/noext');
});

test('readDoc: rejects paths outside plans/ and reviews/', async () => {
  const cwd = tmp();
  write(cwd, 'other/c.md', '# c');
  write(cwd, 'root.md', '# root');
  await assertRejected(cwd, 'other/c.md');
  await assertRejected(cwd, 'root.md');
});

test('readDoc: rejects a missing file without throwing', async () => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'plans'));
  await assertRejected(cwd, 'plans/missing.md');
});

test('readDoc: rejects a symlink pointing outside the folder', async (t) => {
  const cwd = tmp();
  const outside = tmp();
  const target = path.join(outside, 'secret.md');
  fs.writeFileSync(target, '# secret');
  fs.mkdirSync(path.join(cwd, 'plans'));
  const link = path.join(cwd, 'plans', 'link.md');
  try {
    fs.symlinkSync(target, link);
  } catch (e) {
    t.skip(`symlinks not permitted: ${e.code || e.message}`);
    return;
  }
  await assertRejected(cwd, 'plans/link.md');
});

test('readDoc: rejects files over 2 MB', async () => {
  const cwd = tmp();
  write(cwd, 'plans/big.md', Buffer.alloc(2 * 1024 * 1024 + 1, 'a'));
  await assertRejected(cwd, 'plans/big.md');
});

test('readDoc: accepts a file of exactly 2 MB', async () => {
  const cwd = tmp();
  write(cwd, 'plans/edge.html', Buffer.alloc(2 * 1024 * 1024, 'a'));
  const res = await readDoc(cwd, LEGACY, 'plans/edge.html');
  assert.equal(res.ok, true);
});

// --- resolveDoc / readDoc with configured folders ---------------------------

test('readDoc: a root doc opens when "." is configured, not by default', async () => {
  const cwd = tmp();
  write(cwd, 'README.md', '# Readme');
  const res = await readDoc(cwd, cfg(['.']), 'README.md');
  assert.equal(res.ok, true);
  assert.match(res.html, /<h1[^>]*>Readme<\/h1>/);
  await assertRejected(cwd, 'README.md');
});

test('readDoc: archived docs open; other subfolders do not', async () => {
  const cwd = tmp();
  write(cwd, 'plans/archive/old.md', '# old');
  write(cwd, 'plans/sub/x.md', '# x');
  write(cwd, 'archive/root-old.md', '# r');
  assert.equal((await readDoc(cwd, LEGACY, 'plans/archive/old.md')).ok, true);
  assert.equal((await readDoc(cwd, cfg(['.']), 'archive/root-old.md')).ok, true);
  await assertRejected(cwd, 'plans/sub/x.md');
  await assertRejected(cwd, 'plans/archive/../sub/x.md');
});

test('readDoc: a folder that is not configured is rejected', async () => {
  const cwd = tmp();
  write(cwd, 'docs/guide.md', '# g');
  write(cwd, 'plans/a.md', '# a');
  assert.equal((await readDoc(cwd, cfg(['docs']), 'docs/guide.md')).ok, true);
  await assertRejected(cwd, 'docs/guide.md');
  await assertRejected(cwd, 'plans/a.md', cfg(['docs']));
});

test('readDoc: nested configured folders resolve to the right folder', async () => {
  const cwd = tmp();
  write(cwd, 'docs/api/ref.md', '# ref');
  assert.equal((await readDoc(cwd, cfg(['docs/api']), 'docs/api/ref.md')).ok, true);
  await assertRejected(cwd, 'docs/api/ref.md', cfg(['docs']));
});

test('readDoc: a vanished file says so instead of throwing', async () => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'plans'));
  const res = await readDoc(cwd, LEGACY, 'plans/gone.md');
  assert.equal(res.ok, false);
  assert.match(res.error, /gone\.md no longer exists/);
});

test('readDoc: a configured folder that links outside the project is rejected', async (t) => {
  const cwd = tmp();
  const outside = tmp();
  fs.writeFileSync(path.join(outside, 'secret.md'), '# secret');
  try {
    fs.symlinkSync(outside, path.join(cwd, 'docs'), 'junction');
  } catch (e) {
    t.skip(`links not permitted: ${e.code || e.message}`);
    return;
  }
  await assertRejected(cwd, 'docs/secret.md', cfg(['docs']));
});

test('resolveDoc: returns the file, folder, archived flag and name', async () => {
  const cwd = tmp();
  write(cwd, 'plans/archive/old.md', 'x');
  const res = await resolveDoc(cwd, LEGACY, 'plans/archive/old.md');
  assert.equal(res.ok, true);
  assert.equal(res.folder, 'plans');
  assert.equal(res.archived, true);
  assert.equal(res.name, 'old.md');
  // .native, like fs.promises.realpath: it expands Windows 8.3 short names
  assert.equal(res.file, fs.realpathSync.native(path.join(cwd, 'plans', 'archive', 'old.md')));
});

// --- resolveDoc: the .workflow/* token --------------------------------------

test('resolveDoc: accepts .workflow/<slug>/<file> and .workflow/archive/<slug>/<file>', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/foo/plan.md', '# live');
  write(cwd, '.workflow/archive/bar/spec.md', '# old');
  write(cwd, '.workflow/Mijn feature é/plan.md', '# é');
  const live = await resolveDoc(cwd, undefined, '.workflow/foo/plan.md');
  assert.equal(live.ok, true);
  assert.equal(live.folder, '.workflow/foo');
  assert.equal(live.archived, false);
  assert.equal(live.name, 'plan.md');
  assert.equal(live.file, real(cwd, '.workflow/foo/plan.md'));
  const old = await resolveDoc(cwd, undefined, '.workflow/archive/bar/spec.md');
  assert.equal(old.ok, true);
  assert.equal(old.folder, '.workflow/bar');
  assert.equal(old.archived, true);
  assert.equal(old.file, real(cwd, '.workflow/archive/bar/spec.md'));
  assert.equal((await resolveDoc(cwd, undefined, '.workflow/Mijn feature é/plan.md')).ok, true);
  const read1 = await readDoc(cwd, undefined, '.workflow/foo/plan.md');
  assert.match(read1.html, /<h1[^>]*>live<\/h1>/);
});

test('resolveDoc: refuses every non-feature path under .workflow/', async () => {
  const cwd = tmp();
  write(cwd, 'secret.md', 's');
  write(cwd, '.workflow/x.md', 'x');
  write(cwd, '.workflow/foo/plan.md', 'x');
  write(cwd, '.workflow/foo/sub/x.md', 'x');
  write(cwd, '.workflow/foo/archive/x.md', 'x');
  write(cwd, '.workflow/archive/x.md', 'x');
  write(cwd, '.workflow/archive/foo/sub/x.md', 'x');
  for (const reserved of ['state', 'memory', 'views', 'yagni', 'archive', 'State', 'MEMORY', 'Views', 'YaGni', 'Archive']) {
    write(cwd, `.workflow/${reserved}/x.md`, 'x');
    write(cwd, `.workflow/archive/${reserved}/x.md`, 'x');
  }
  write(cwd, '.workflow/.hidden/x.md', 'x');
  write(cwd, '.workflow/archive/.hidden/x.md', 'x');
  for (const rel of [
    '.workflow/state/x.md',
    '.workflow/archive/x.md',
    '.workflow/foo/sub/x.md',
    '.workflow/foo/archive/x.md',
    '.workflow/archive/foo/sub/x.md',
    '.workflow/x.md',
    '.workflow/.hidden/x.md',
    '.workflow/archive/.hidden/x.md',
    '.workflow/foo/../x.md',
    '.workflow/foo/../state/x.md',
    '.workflow/archive/../x.md',
    '.workflow/archive/foo/../x.md',
    '.workflow/../secret.md',
    '.workflow\\..\\secret.md',
    '.workflow/foo\\..\\..\\secret.md',
    '../secret.md',
    '.workflow//foo/plan.md',
    '.workflow/foo /plan.md',
    '.workflow/foo./plan.md',
    '.workflow/fo:o/plan.md',
    '.workflow/foo/pla:n.md',
    '.workflow/archive//foo/plan.md',
    '.workflow/./foo/plan.md',
    ...['state', 'memory', 'views', 'yagni', 'archive', 'State', 'MEMORY', 'Views', 'YaGni', 'Archive'].flatMap((r) => [
      `.workflow/${r}/x.md`,
      `.workflow/archive/${r}/x.md`,
    ]),
  ]) {
    const res = await resolveDoc(cwd, undefined, rel);
    assert.equal(res.ok, false, rel);
    assert.doesNotMatch(res.error, /no longer exists/, `${rel} must be refused by the guard, not by a missing file`);
  }
});

test('resolveDoc: .workflow/<slug> is only a feature when the token is configured', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/foo/plan.md', 'x');
  assert.equal((await resolveDoc(cwd, LEGACY, '.workflow/foo/plan.md')).ok, false);
  assert.equal((await resolveDoc(cwd, cfg(['plans']), '.workflow/archive/foo/plan.md')).ok, false);
  assert.equal((await resolveDoc(cwd, cfg(['.workflow/*']), '.workflow/foo/plan.md')).ok, true);
});

test('resolveDoc: other folders still resolve next to the token', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', 'x');
  write(cwd, 'plans/archive/b.md', 'x');
  const both = cfg(['plans', '.workflow/*']);
  assert.equal((await resolveDoc(cwd, both, 'plans/a.md')).ok, true);
  assert.equal((await resolveDoc(cwd, both, 'plans/archive/b.md')).archived, true);
});

test('resolveDoc: a file link leading out of the feature folder is refused', async (t) => {
  const cwd = tmp();
  write(cwd, '.workflow/state/s.md', 'state');
  fs.mkdirSync(path.join(cwd, '.workflow', 'foo'), { recursive: true });
  try {
    fs.symlinkSync(path.join(cwd, '.workflow', 'state', 's.md'), path.join(cwd, '.workflow', 'foo', 'link.md'));
  } catch (e) {
    t.skip(`symlinks not permitted: ${e.code || e.message}`);
    return;
  }
  assert.equal((await resolveDoc(cwd, undefined, '.workflow/foo/link.md')).ok, false);
});

// A junction needs no privileges on Windows; elsewhere it is a plain symlink.
function junction(t, target, linkPath) {
  try {
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    fs.symlinkSync(target, linkPath, 'junction');
    return true;
  } catch (e) {
    t.skip(`links not permitted: ${e.code || e.message}`);
    return false;
  }
}

test('resolveDoc: a junction at .workflow pointing outside is refused', async (t) => {
  const cwd = tmp();
  const outside = tmp();
  write(outside, 'foo/plan.md', 'secret');
  write(outside, 'archive/foo/plan.md', 'secret');
  if (!junction(t, outside, path.join(cwd, '.workflow'))) return;
  assert.equal((await resolveDoc(cwd, undefined, '.workflow/foo/plan.md')).ok, false);
  assert.equal((await resolveDoc(cwd, undefined, '.workflow/archive/foo/plan.md')).ok, false);
  assert.deepEqual(await listDocs(cwd), []);
});

test('resolveDoc: a junction at .workflow/<slug> pointing outside is refused', async (t) => {
  const cwd = tmp();
  const outside = tmp();
  write(outside, 'plan.md', 'secret');
  write(cwd, '.workflow/ok/plan.md', 'fine');
  if (!junction(t, outside, path.join(cwd, '.workflow', 'foo'))) return;
  const res = await resolveDoc(cwd, undefined, '.workflow/foo/plan.md');
  assert.equal(res.ok, false);
  assert.doesNotMatch(res.error, /no longer exists/);
  assert.equal((await resolveDoc(cwd, undefined, '.workflow/ok/plan.md')).ok, true);
  assert.deepEqual(rels(await listDocs(cwd)), ['.workflow/ok/plan.md']);
});

test('resolveDoc: a junction at .workflow/<slug> onto a reserved folder is refused', async (t) => {
  const cwd = tmp();
  write(cwd, '.workflow/state/s.md', 'state');
  if (!junction(t, path.join(cwd, '.workflow', 'state'), path.join(cwd, '.workflow', 'foo'))) return;
  assert.equal((await resolveDoc(cwd, undefined, '.workflow/foo/s.md')).ok, false);
});

test('resolveDoc: a junction at .workflow/archive pointing outside is refused', async (t) => {
  const cwd = tmp();
  const outside = tmp();
  write(outside, 'foo/plan.md', 'secret');
  write(cwd, '.workflow/ok/plan.md', 'fine');
  if (!junction(t, outside, path.join(cwd, '.workflow', 'archive'))) return;
  const res = await resolveDoc(cwd, undefined, '.workflow/archive/foo/plan.md');
  assert.equal(res.ok, false);
  assert.doesNotMatch(res.error, /no longer exists/);
  assert.deepEqual(rels(await listDocs(cwd)), ['.workflow/ok/plan.md']);
});

test('resolveDoc: a junction at .workflow/archive/<slug> pointing outside is refused', async (t) => {
  const cwd = tmp();
  const outside = tmp();
  write(outside, 'plan.md', 'secret');
  fs.mkdirSync(path.join(cwd, '.workflow', 'archive'), { recursive: true });
  if (!junction(t, outside, path.join(cwd, '.workflow', 'archive', 'foo'))) return;
  const res = await resolveDoc(cwd, undefined, '.workflow/archive/foo/plan.md');
  assert.equal(res.ok, false);
  assert.doesNotMatch(res.error, /no longer exists/);
  assert.deepEqual(await listDocs(cwd), []);
});

// --- archiveDoc / restoreDoc ------------------------------------------------

const read = (cwd, rel) => fs.readFileSync(path.join(cwd, ...rel.split('/')), 'utf8');
const exists = (cwd, rel) => fs.existsSync(path.join(cwd, ...rel.split('/')));

test('archiveDoc: moves the doc into <folder>/archive/, creating it', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', 'A');
  const res = await archiveDoc(cwd, LEGACY, 'plans/a.md');
  assert.deepEqual(res, { ok: true, rel: 'plans/archive/a.md' });
  assert.equal(exists(cwd, 'plans/a.md'), false);
  assert.equal(read(cwd, 'plans/archive/a.md'), 'A');
});

test('archiveDoc: a name clash picks a free name and never overwrites', async () => {
  const cwd = tmp();
  write(cwd, 'plans/archive/a.md', 'first');
  write(cwd, 'plans/a.md', 'second');
  assert.deepEqual(await archiveDoc(cwd, LEGACY, 'plans/a.md'), { ok: true, rel: 'plans/archive/a (2).md' });
  write(cwd, 'plans/a.md', 'third');
  assert.deepEqual(await archiveDoc(cwd, LEGACY, 'plans/a.md'), { ok: true, rel: 'plans/archive/a (3).md' });
  assert.equal(read(cwd, 'plans/archive/a.md'), 'first');
  assert.equal(read(cwd, 'plans/archive/a (2).md'), 'second');
  assert.equal(read(cwd, 'plans/archive/a (3).md'), 'third');
});

test('restoreDoc: moves an archived doc back, with the same clash rule', async () => {
  const cwd = tmp();
  write(cwd, 'plans/archive/a.md', 'old');
  write(cwd, 'plans/a.md', 'new');
  assert.deepEqual(await restoreDoc(cwd, LEGACY, 'plans/archive/a.md'), { ok: true, rel: 'plans/a (2).md' });
  assert.equal(read(cwd, 'plans/a.md'), 'new');
  assert.equal(read(cwd, 'plans/a (2).md'), 'old');
  assert.equal(exists(cwd, 'plans/archive/a.md'), false);
});

test('archiveDoc / restoreDoc: refuse the wrong direction', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', 'x');
  write(cwd, 'plans/archive/b.md', 'y');
  const again = await archiveDoc(cwd, LEGACY, 'plans/archive/b.md');
  assert.equal(again.ok, false);
  const notArchived = await restoreDoc(cwd, LEGACY, 'plans/a.md');
  assert.equal(notArchived.ok, false);
  assert.equal(read(cwd, 'plans/a.md'), 'x');
  assert.equal(read(cwd, 'plans/archive/b.md'), 'y');
});

test('archiveDoc / restoreDoc: a missing file or guarded path is an error, never a throw', async () => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'plans'));
  write(cwd, 'secret.md', 's');
  for (const [fn, rel] of [
    [archiveDoc, 'plans/gone.md'],
    [restoreDoc, 'plans/archive/gone.md'],
    [archiveDoc, '../secret.md'],
    [archiveDoc, 'secret.md'],
  ]) {
    let res;
    await assert.doesNotReject(async () => {
      res = await fn(cwd, LEGACY, rel);
    });
    assert.equal(res.ok, false, rel);
    assert.equal(typeof res.error, 'string');
  }
  assert.equal(read(cwd, 'secret.md'), 's');
});

test('archiveDoc / restoreDoc: work for root docs when "." is configured', async () => {
  const cwd = tmp();
  write(cwd, 'README.md', 'R');
  assert.deepEqual(await archiveDoc(cwd, cfg(['.']), 'README.md'), { ok: true, rel: 'archive/README.md' });
  assert.deepEqual(await restoreDoc(cwd, cfg(['.']), 'archive/README.md'), { ok: true, rel: 'README.md' });
  assert.equal(read(cwd, 'README.md'), 'R');
});

test('archiveDoc: an archive/ that links outside the folder is refused, file stays put', async (t) => {
  const cwd = tmp();
  const outside = tmp();
  write(cwd, 'plans/a.md', 'A');
  try {
    fs.symlinkSync(outside, path.join(cwd, 'plans', 'archive'), 'junction');
  } catch (e) {
    t.skip(`links not permitted: ${e.code || e.message}`);
    return;
  }
  const res = await archiveDoc(cwd, LEGACY, 'plans/a.md');
  assert.equal(res.ok, false);
  assert.equal(read(cwd, 'plans/a.md'), 'A');
  assert.deepEqual(fs.readdirSync(outside), []);
});

// --- archiveDoc / restoreDoc: whole .workflow/<slug>/ folders ---------------

test('archiveDoc: a .workflow doc moves its whole feature folder into .workflow/archive/', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/foo/plan.md', 'P');
  write(cwd, '.workflow/foo/spec.md', 'S');
  write(cwd, '.workflow/foo/sub/deep.md', 'D');
  write(cwd, '.workflow/bar/plan.md', 'B');
  const res = await archiveDoc(cwd, undefined, '.workflow/foo/plan.md');
  assert.deepEqual(res, { ok: true, rel: '.workflow/archive/foo/plan.md' });
  assert.equal(exists(cwd, '.workflow/foo'), false);
  assert.equal(read(cwd, '.workflow/archive/foo/plan.md'), 'P');
  assert.equal(read(cwd, '.workflow/archive/foo/spec.md'), 'S');
  assert.equal(read(cwd, '.workflow/archive/foo/sub/deep.md'), 'D');
  assert.equal(read(cwd, '.workflow/bar/plan.md'), 'B', 'other features stay');
});

test('archiveDoc: a folder clash appends " (2)" to the whole folder name, never overwriting', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/archive/foo/plan.md', 'first');
  write(cwd, '.workflow/foo/plan.md', 'second');
  assert.deepEqual(await archiveDoc(cwd, undefined, '.workflow/foo/plan.md'), {
    ok: true,
    rel: '.workflow/archive/foo (2)/plan.md',
  });
  write(cwd, '.workflow/foo/plan.md', 'third');
  assert.deepEqual(await archiveDoc(cwd, undefined, '.workflow/foo/plan.md'), {
    ok: true,
    rel: '.workflow/archive/foo (3)/plan.md',
  });
  assert.equal(read(cwd, '.workflow/archive/foo/plan.md'), 'first');
  assert.equal(read(cwd, '.workflow/archive/foo (2)/plan.md'), 'second');
  assert.equal(read(cwd, '.workflow/archive/foo (3)/plan.md'), 'third');
});

test('archiveDoc: a dotted slug is not split like a file name (v1.2-fix twice -> v1.2-fix (2))', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/v1.2-fix/plan.md', 'one');
  assert.deepEqual(await archiveDoc(cwd, undefined, '.workflow/v1.2-fix/plan.md'), {
    ok: true,
    rel: '.workflow/archive/v1.2-fix/plan.md',
  });
  write(cwd, '.workflow/v1.2-fix/plan.md', 'two');
  assert.deepEqual(await archiveDoc(cwd, undefined, '.workflow/v1.2-fix/plan.md'), {
    ok: true,
    rel: '.workflow/archive/v1.2-fix (2)/plan.md',
  });
  assert.equal(read(cwd, '.workflow/archive/v1.2-fix (2)/plan.md'), 'two');
});

test('restoreDoc: a .workflow feature folder moves back, under a free name when the slug is taken', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/archive/foo/plan.md', 'old');
  write(cwd, '.workflow/archive/foo/spec.md', 'oldspec');
  assert.deepEqual(await restoreDoc(cwd, undefined, '.workflow/archive/foo/spec.md'), {
    ok: true,
    rel: '.workflow/foo/spec.md',
  });
  assert.equal(read(cwd, '.workflow/foo/plan.md'), 'old');
  assert.equal(exists(cwd, '.workflow/archive/foo'), false);

  write(cwd, '.workflow/archive/foo/plan.md', 'older');
  assert.deepEqual(await restoreDoc(cwd, undefined, '.workflow/archive/foo/plan.md'), {
    ok: true,
    rel: '.workflow/foo (2)/plan.md',
  });
  assert.equal(read(cwd, '.workflow/foo/plan.md'), 'old', 'the live folder is untouched');
  assert.equal(read(cwd, '.workflow/foo (2)/plan.md'), 'older');
});

test('archiveDoc / restoreDoc: .workflow docs refuse the wrong direction', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/foo/plan.md', 'x');
  write(cwd, '.workflow/archive/bar/plan.md', 'y');
  assert.equal((await archiveDoc(cwd, undefined, '.workflow/archive/bar/plan.md')).ok, false);
  assert.equal((await restoreDoc(cwd, undefined, '.workflow/foo/plan.md')).ok, false);
  assert.equal(read(cwd, '.workflow/foo/plan.md'), 'x');
  assert.equal(read(cwd, '.workflow/archive/bar/plan.md'), 'y');
});

test('archiveDoc: a .workflow/archive that links elsewhere is refused, folder stays put', async (t) => {
  const cwd = tmp();
  const outside = tmp();
  write(cwd, '.workflow/foo/plan.md', 'P');
  try {
    fs.symlinkSync(outside, path.join(cwd, '.workflow', 'archive'), 'junction');
  } catch (e) {
    t.skip(`links not permitted: ${e.code || e.message}`);
    return;
  }
  const res = await archiveDoc(cwd, undefined, '.workflow/foo/plan.md');
  assert.equal(res.ok, false);
  assert.equal(read(cwd, '.workflow/foo/plan.md'), 'P');
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('archiveDoc / restoreDoc: a failed folder rename names the feature and leaves the folder', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/foo/plan.md', 'P');
  const eperm = async () => {
    const e = new Error('EPERM: operation not permitted, rename');
    e.code = 'EPERM';
    throw e;
  };
  const res = await archiveDoc(cwd, undefined, '.workflow/foo/plan.md', eperm);
  assert.equal(res.ok, false);
  assert.match(res.error, /^Could not archive feature foo: /);
  assert.match(res.error, /EPERM/);
  assert.equal(read(cwd, '.workflow/foo/plan.md'), 'P');

  write(cwd, '.workflow/archive/bar/plan.md', 'B');
  const back = await restoreDoc(cwd, undefined, '.workflow/archive/bar/plan.md', eperm);
  assert.equal(back.ok, false);
  assert.match(back.error, /^Could not restore feature bar: /);
  assert.equal(read(cwd, '.workflow/archive/bar/plan.md'), 'B');
});

test('docAction: open, reveal, trash and browser still act on the single .workflow file', async () => {
  const cwd = tmp();
  write(cwd, '.workflow/foo/plan.html', '<p>x</p>');
  write(cwd, '.workflow/foo/spec.md', 'S');
  const file = fs.realpathSync.native(path.join(cwd, '.workflow', 'foo', 'plan.html'));
  const { ops, calls } = fakeOps();
  for (const action of ['open', 'reveal', 'trash', 'browser']) {
    assert.deepEqual(await docAction(cwd, undefined, '.workflow/foo/plan.html', action, ops), { ok: true });
  }
  assert.deepEqual(calls, [
    ['open', file],
    ['reveal', file],
    ['trash', file],
    ['browser', file],
  ]);
  assert.equal(read(cwd, '.workflow/foo/spec.md'), 'S');
});

// --- docAction (main's docs:action dispatch, Electron calls injected) -------

function fakeOps(overrides = {}) {
  const calls = [];
  const ops = {
    trashItem: async (f) => calls.push(['trash', f]),
    showItemInFolder: (f) => calls.push(['reveal', f]),
    openInEditor: async (f) => {
      calls.push(['open', f]);
      return { ok: true };
    },
    openInBrowser: async (f) => calls.push(['browser', f]),
    tempDir: tmp(),
    ...overrides,
  };
  return { ops, calls };
}

test('docAction: open, reveal and trash act on the resolved real file', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', 'A');
  const file = fs.realpathSync.native(path.join(cwd, 'plans', 'a.md'));
  const { ops, calls } = fakeOps();
  for (const action of ['open', 'reveal', 'trash']) {
    assert.deepEqual(await docAction(cwd, LEGACY, 'plans/a.md', action, ops), { ok: true });
  }
  assert.deepEqual(calls, [
    ['open', file],
    ['reveal', file],
    ['trash', file],
  ]);
});

test('docAction: archive and restore go through archiveDoc / restoreDoc', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', 'A');
  const { ops, calls } = fakeOps();
  assert.deepEqual(await docAction(cwd, LEGACY, 'plans/a.md', 'archive', ops), {
    ok: true,
    rel: 'plans/archive/a.md',
  });
  assert.deepEqual(await docAction(cwd, LEGACY, 'plans/archive/a.md', 'restore', ops), {
    ok: true,
    rel: 'plans/a.md',
  });
  assert.deepEqual(calls, []);
});

test('docAction: a failed trash reports and leaves the file (no permanent delete)', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', 'A');
  const { ops } = fakeOps({
    trashItem: async () => {
      throw new Error('no recycle bin');
    },
  });
  const res = await docAction(cwd, LEGACY, 'plans/a.md', 'trash', ops);
  assert.equal(res.ok, false);
  assert.match(res.error, /Recycle Bin: no recycle bin/);
  assert.equal(read(cwd, 'plans/a.md'), 'A');
});

test('docAction: an editor error is passed through', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', 'A');
  const { ops } = fakeOps({ openInEditor: async () => ({ error: 'code not found' }) });
  assert.deepEqual(await docAction(cwd, LEGACY, 'plans/a.md', 'open', ops), { ok: false, error: 'code not found' });
});

test('docAction: unknown actions and guarded paths never reach the OS', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', 'A');
  write(cwd, 'secret.md', 'S');
  const { ops, calls } = fakeOps();
  assert.equal((await docAction(cwd, LEGACY, 'plans/a.md', 'delete', ops)).ok, false);
  assert.equal((await docAction(cwd, LEGACY, 'plans/a.md', undefined, ops)).ok, false);
  for (const action of ['open', 'reveal', 'trash', 'browser']) {
    assert.equal((await docAction(cwd, LEGACY, '../secret.md', action, ops)).ok, false);
    assert.equal((await docAction(cwd, LEGACY, 'secret.md', action, ops)).ok, false);
  }
  assert.deepEqual(calls, []);
});

// --- docAction 'browser' (open the shown doc in the default browser) --------

const { pathToFileURL } = require('node:url');
const crypto = require('node:crypto');

const real = (cwd, rel) => fs.realpathSync.native(path.join(cwd, ...rel.split('/')));
const hash8 = (file) => crypto.createHash('sha1').update(file).digest('hex').slice(0, 8);
const baseHref = (page) => (page.match(/<base href="([^"]*)"/) || [])[1];

test('docAction browser: an .html doc opens as the file itself, no temp page', async () => {
  const cwd = tmp();
  write(cwd, 'plans/r.html', '<h1>R</h1>');
  const { ops, calls } = fakeOps();
  assert.deepEqual(await docAction(cwd, cfg(['plans']), 'plans/r.html', 'browser', ops), { ok: true });
  assert.deepEqual(calls, [['browser', real(cwd, 'plans/r.html')]]);
  assert.deepEqual(fs.readdirSync(ops.tempDir), []);
});

test('docAction browser: a .md doc is rendered to a standalone page in tempDir and that page opens', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', '# Title\n\n![pic](pic.png)');
  const { ops, calls } = fakeOps();
  assert.deepEqual(await docAction(cwd, LEGACY, 'plans/a.md', 'browser', ops), { ok: true });
  const file = real(cwd, 'plans/a.md');
  const pagePath = path.join(ops.tempDir, `a-${hash8(file)}.html`);
  assert.deepEqual(calls, [['browser', pagePath]]);
  const page = fs.readFileSync(pagePath, 'utf8');
  assert.match(page, /<meta charset="utf-8">/);
  assert.match(page, /<h1>Title<\/h1>/);
  assert.match(page, /Content-Security-Policy" content="default-src 'none'/);
  assert.equal(baseHref(page), pathToFileURL(path.dirname(file) + path.sep).href);
  assert.match(baseHref(page), /\/plans\/$/);
});

test('docAction browser: an archived doc gets its archive folder as base', async () => {
  const cwd = tmp();
  write(cwd, 'plans/archive/a.md', '# A');
  const { ops, calls } = fakeOps();
  assert.deepEqual(await docAction(cwd, LEGACY, 'plans/archive/a.md', 'browser', ops), { ok: true });
  assert.match(baseHref(fs.readFileSync(calls[0][1], 'utf8')), /\/plans\/archive\/$/);
});

test('docAction browser: .txt text is escaped into a plain pre', async () => {
  const cwd = tmp();
  write(cwd, 'plans/n.txt', '<b>&');
  const { ops, calls } = fakeOps();
  assert.deepEqual(await docAction(cwd, cfg(['plans'], ['.txt']), 'plans/n.txt', 'browser', ops), { ok: true });
  assert.match(fs.readFileSync(calls[0][1], 'utf8'), /<pre class="plain">&lt;b&gt;&amp;<\/pre>/);
});

test('docAction browser: non-ASCII names and text survive, base href is percent-encoded', async () => {
  const cwd = tmp();
  write(cwd, 'plans/é b #1.md', 'héllo — ✓');
  const { ops, calls } = fakeOps();
  assert.deepEqual(await docAction(cwd, LEGACY, 'plans/é b #1.md', 'browser', ops), { ok: true });
  const page = fs.readFileSync(calls[0][1], 'utf8');
  assert.match(page, /héllo — ✓/);
  assert.doesNotMatch(baseHref(page), /[ #é]/);
});

test('docAction browser: temp pages are per doc, reused on reopen, and the stem is capped', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', 'one');
  write(cwd, 'reviews/a.md', 'two');
  const long = 'x'.repeat(200);
  write(cwd, `plans/${long}.md`, 'long');
  const { ops, calls } = fakeOps();
  for (const rel of ['plans/a.md', 'reviews/a.md', 'plans/a.md', `plans/${long}.md`]) {
    assert.equal((await docAction(cwd, LEGACY, rel, 'browser', ops)).ok, true);
  }
  const pages = calls.map((c) => c[1]);
  assert.notEqual(pages[0], pages[1]);
  assert.equal(pages[0], pages[2]);
  assert.ok(path.basename(pages[3]).length <= 60 + '-12345678.html'.length);
  assert.equal(fs.readdirSync(ops.tempDir).length, 3);
});

test('docAction browser: a missing or oversized doc never reaches the OS', async () => {
  const cwd = tmp();
  const big = 'x'.repeat(2 * 1024 * 1024 + 1);
  write(cwd, 'plans/big.md', big);
  write(cwd, 'plans/big.html', big);
  const { ops, calls } = fakeOps();
  const missing = await docAction(cwd, LEGACY, 'plans/gone.md', 'browser', ops);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /no longer exists/);
  for (const rel of ['plans/big.md', 'plans/big.html']) {
    const res = await docAction(cwd, LEGACY, rel, 'browser', ops);
    assert.equal(res.ok, false);
    assert.match(res.error, /larger than 2 MB/);
  }
  assert.deepEqual(calls, []);
});

test('docAction browser: an open failure or unwritable tempDir is reported', async () => {
  const cwd = tmp();
  write(cwd, 'plans/a.md', 'A');
  const failing = fakeOps({
    openInBrowser: async () => {
      throw new Error('no handler');
    },
  });
  const res = await docAction(cwd, LEGACY, 'plans/a.md', 'browser', failing.ops);
  assert.equal(res.ok, false);
  assert.match(res.error, /Could not open a\.md in the browser: no handler/);

  const blocker = write(tmp(), 'file', 'not a dir');
  const { ops, calls } = fakeOps({ tempDir: path.join(blocker, 'sub') });
  const res2 = await docAction(cwd, LEGACY, 'plans/a.md', 'browser', ops);
  assert.equal(res2.ok, false);
  assert.match(res2.error, /in the browser: /);
  assert.deepEqual(calls, []);
});
