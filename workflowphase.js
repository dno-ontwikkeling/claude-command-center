'use strict';

// ---------------------------------------------------------------------------
// Workflow phase at a glance: read where a feature is in the workflow from the
// docs the workflow plugin writes to <cwd>/.workflow/<slug>/ (spec.md, plan.md).
// A feature's plan.md (else spec.md) carries a `Phase:` line; the step count is
// the checkboxes under the plan's `## Steps`. No electron dependency (fs/path
// only) so it can be unit tested under `node --test` (see
// test/workflowphase.test.js). Everything is async and never throws: a missing,
// unreadable, oversized or dangling file just means "nothing to show".
//
// isValidSlug is the one slug rule, shared by ccommand.js and every
// `workflow:*` IPC handler, because a slug from outside becomes a path segment.
// ---------------------------------------------------------------------------

const fs = require('fs');
const path = require('path');

const WORKFLOW_DIR = '.workflow';
const PHASES = Object.freeze(['brainstorm', 'plan', 'work', 'review', 'done']);
const RESERVED = Object.freeze(['archive', 'state', 'memory', 'views', 'yagni']);
const MAX_SLUG = 80;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
// A file created this long before `since` still counts as created after it
// (coarse timestamps, a skill writing a moment before the session notes `since`).
const BIRTH_SLACK_MS = 2000;

const ILLEGAL_CHARS = /[/\\<>:"|?*\x00-\x1f]/;
const DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

// True when `s` can safely be a folder name under .workflow/ on every platform.
function isValidSlug(s) {
  if (typeof s !== 'string' || s.length === 0 || s.length > MAX_SLUG) return false;
  if (ILLEGAL_CHARS.test(s)) return false;
  if (s.startsWith('.') || s.endsWith('.') || s.endsWith(' ')) return false;
  if (RESERVED.includes(s.toLowerCase())) return false;
  // Windows ignores the extension (and trailing spaces before it) of a device name.
  if (DEVICE_NAME.test(s.split('.')[0].trimEnd())) return false;
  return true;
}

function normalizeText(md) {
  return String(md).replace(/^﻿/, '').replace(/\r/g, '');
}

// The phase word from the header of a doc (before the first `## ` heading), or
// null when there is none or it is not one of the known words.
function readPhase(md) {
  if (typeof md !== 'string') return null;
  for (const line of normalizeText(md).split('\n')) {
    if (line.startsWith('## ')) return null;
    const m = /^\s*(?:\*\*)?phase:(?:\*\*)?[ \t]*(\S*)/i.exec(line);
    if (!m) continue;
    const word = m[1].replace(/[.,;:)*]+$/, '').toLowerCase();
    return PHASES.includes(word) ? word : null;
  }
  return null;
}

// Ticked and total checkboxes (`- [ ]`, `* [x]`, any indent) under `## Steps`,
// up to the next `## ` heading. `###` does not end the section; code fences are
// skipped.
function countSteps(md) {
  const out = { done: 0, total: 0 };
  if (typeof md !== 'string') return out;
  let inSteps = false;
  let fence = null;
  for (const line of normalizeText(md).split('\n')) {
    const f = /^\s*(```|~~~)/.exec(line);
    if (f) {
      if (fence === null) fence = f[1];
      else if (fence === f[1]) fence = null;
      continue;
    }
    if (fence !== null) continue;
    if (line.startsWith('## ')) {
      inSteps = /^##\s+steps\s*$/i.test(line);
      continue;
    }
    if (!inSteps) continue;
    const m = /^\s*[-*]\s+\[([ xX])\]/.exec(line);
    if (!m) continue;
    out.total += 1;
    if (m[1] !== ' ') out.done += 1;
  }
  return out;
}

// Plain files only: a symlink or junction is never followed, so a link cannot
// make us read outside the project. Returns the Stats or null.
async function statFile(file) {
  try {
    const st = await fs.promises.lstat(file);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

async function readSmallFile(file) {
  try {
    const st = await statFile(file);
    if (!st || st.size > MAX_FILE_BYTES) return null;
    return await fs.promises.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

// Feature folders under <cwd>/.workflow: { slug, dir, hasSpec, hasPlan }. A
// feature is a real (non-link) non-dot folder that is not reserved and holds a
// spec.md or plan.md. Sorted by name.
async function featureFolders(cwd) {
  if (typeof cwd !== 'string' || cwd === '') return [];
  const root = path.join(cwd, WORKFLOW_DIR);
  let entries;
  try {
    entries = await fs.promises.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory() || !isValidSlug(e.name)) continue;
    const dir = path.join(root, e.name);
    const [spec, plan] = await Promise.all([statFile(path.join(dir, 'spec.md')), statFile(path.join(dir, 'plan.md'))]);
    if (!spec && !plan) continue;
    out.push({ slug: e.name, dir, hasSpec: !!spec, hasPlan: !!plan });
  }
  out.sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  return out;
}

// plan.md wins entirely: when it exists, the phase and counts come only from it.
async function stateOf(f) {
  const name = f.hasPlan ? 'plan.md' : 'spec.md';
  const md = await readSmallFile(path.join(f.dir, name));
  return {
    slug: f.slug,
    phase: md === null ? null : readPhase(md),
    rel: `${WORKFLOW_DIR}/${f.slug}/${name}`,
    ...(f.hasPlan && md !== null ? countSteps(md) : { done: 0, total: 0 }),
  };
}

// Every feature of a folder as { slug, phase }, `done` ones last.
async function listFeatures(cwd) {
  try {
    const folders = await featureFolders(cwd);
    const all = await Promise.all(
      folders.map(async (f) => {
        const s = await stateOf(f);
        return { slug: s.slug, phase: s.phase };
      }),
    );
    return [...all.filter((f) => f.phase !== 'done'), ...all.filter((f) => f.phase === 'done')];
  } catch {
    return [];
  }
}

// { slug, phase, rel, done, total } for one feature, or null for an invalid
// slug or a feature that does not exist (archived ones live elsewhere).
async function featureState(cwd, slug) {
  try {
    if (typeof cwd !== 'string' || cwd === '' || !isValidSlug(slug)) return null;
    const dir = path.join(cwd, WORKFLOW_DIR, slug);
    const [dirSt, spec, plan] = await Promise.all([
      fs.promises.lstat(dir).catch(() => null),
      statFile(path.join(dir, 'spec.md')),
      statFile(path.join(dir, 'plan.md')),
    ]);
    if (!dirSt || !dirSt.isDirectory() || (!spec && !plan)) return null;
    return await stateOf({ slug, dir, hasSpec: !!spec, hasPlan: !!plan });
  } catch {
    return null;
  }
}

// The slug of the feature whose spec.md/plan.md was created (birth time, not
// modified) earliest at or after sinceMs - 2 s, or null. `stat` is injectable
// for tests (file times cannot be set on every platform).
async function firstFeatureSince(cwd, sinceMs, stat = fs.promises.stat) {
  try {
    if (typeof sinceMs !== 'number' || !Number.isFinite(sinceMs)) return null;
    const threshold = sinceMs - BIRTH_SLACK_MS;
    let best = null;
    for (const f of await featureFolders(cwd)) {
      const names = [f.hasSpec && 'spec.md', f.hasPlan && 'plan.md'].filter(Boolean);
      for (const name of names) {
        let birth;
        try {
          birth = (await stat(path.join(f.dir, name))).birthtimeMs;
        } catch {
          continue;
        }
        if (typeof birth !== 'number' || !Number.isFinite(birth) || birth <= 0 || birth < threshold) continue;
        if (best === null || birth < best.birth) best = { slug: f.slug, birth };
      }
    }
    return best ? best.slug : null;
  } catch {
    return null;
  }
}

module.exports = {
  isValidSlug,
  readPhase,
  countSteps,
  listFeatures,
  featureState,
  firstFeatureSince,
};
