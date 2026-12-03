'use strict';

// package.json `build.files` lists every main-process file by name, so a module
// that main.js requires but that is missing from the list only fails in the
// packaged app ("Cannot find module"). Walk the local requires reachable from
// main.js and check each one is covered by an exact entry or a `dir/**` glob.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const FILES = pkg.build.files;

function resolveLocal(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [base, base + '.js', base + '.json', path.join(base, 'index.js')];
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

function localRequires(file) {
  const src = fs.readFileSync(file, 'utf8');
  const out = [];
  const re = /\brequire\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(src))) out.push(m[1]);
  return out;
}

function reachableFromMain() {
  const seen = new Set();
  const missing = [];
  const queue = [path.join(ROOT, 'main.js')];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!file.endsWith('.js')) continue;
    for (const spec of localRequires(file)) {
      const resolved = resolveLocal(file, spec);
      if (resolved) queue.push(resolved);
      else missing.push(`${path.relative(ROOT, file)} -> ${spec}`);
    }
  }
  return { files: [...seen].map((f) => path.relative(ROOT, f).split(path.sep).join('/')), missing };
}

function covered(rel) {
  return FILES.some((entry) => {
    if (entry === rel) return true;
    if (entry.endsWith('/**')) return rel.startsWith(entry.slice(0, -2));
    return false;
  });
}

test('every local module reachable from main.js resolves to a file', () => {
  const { missing } = reachableFromMain();
  assert.deepEqual(missing, []);
});

test('every local module reachable from main.js is listed in package.json build.files', () => {
  const { files } = reachableFromMain();
  assert.ok(files.includes('main.js') && files.length > 10, 'walked the require graph');
  const notPackaged = files.filter((f) => !covered(f));
  assert.deepEqual(notPackaged, []);
});

test('the new workflow modules are packaged', () => {
  assert.ok(FILES.includes('workflowphase.js'));
  assert.ok(FILES.includes('featurewatch.js'));
});
