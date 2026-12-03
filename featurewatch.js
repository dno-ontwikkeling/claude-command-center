'use strict';

// ---------------------------------------------------------------------------
// Feature watcher: reports project folders whose `<dir>/.workflow` changed.
//
// One recursive fs.watch per folder, on `<dir>/.workflow` only; the folder
// itself is never watched, so it can still be renamed or removed. A recursive
// watch holds a single handle on the watched root. Deleting that root turns the
// watch delete-pending (Node >= 22 reports `rename`) and a watcher never
// survives recreation of the root, so a root that vanished, errored, or did
// not exist yet goes "pending" and one interval timer re-checks every pending
// root once per `rearmMs`. Arming a root reports it as changed, so the first
// file of a new `.workflow/` shows up within about a second.
//
// Electron-free and logger-free so `node --test` can load it. `watch` and
// `exists` are injectable, and timers are looked up at call time so tests can
// mock them.
// ---------------------------------------------------------------------------

const fs = require('fs');
const path = require('path');
const { normPath, isUnder } = require('./ccpaths');

const IGNORED_TOP = new Set(['state', 'memory']);

// `filename` is relative to the watched root, uses backslashes on Windows, may
// be a Buffer, and is null after a buffer overflow (never ignored then).
function isIgnored(filename) {
  if (filename === null || filename === undefined) return false;
  const rel = String(filename).replace(/\\/g, '/').replace(/^(\.?\/)+/, '');
  if (!rel) return false;
  return IGNORED_TOP.has(rel.split('/')[0].toLowerCase());
}

function createFeatureWatcher({
  watch = fs.watch,
  exists = fs.existsSync,
  onChange = () => {},
  debounceMs = 150,
  rearmMs = 1000,
} = {}) {
  // key (normPath of dir) -> { key, dir, root, watcher, timer, gen }
  const entries = new Map();
  let interval = null;
  let batch = [];
  let flushTimer = null;
  let disposed = false;

  function flush() {
    flushTimer = null;
    const dirs = batch;
    batch = [];
    if (!dirs.length || disposed) return;
    try {
      onChange(dirs);
    } catch {
      /* a failing listener must not break watching */
    }
  }

  function schedule(entry) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (entries.get(entry.key) !== entry) return;
      batch.push(entry.dir);
      if (!flushTimer) flushTimer = setTimeout(flush, 0);
    }, debounceMs);
  }

  function closeHandle(entry) {
    const w = entry.watcher;
    entry.watcher = null;
    if (!w) return;
    try {
      w.close();
    } catch {
      /* already closed */
    }
  }

  // Root vanished or the watcher failed: drop the handle, wait for the
  // interval to re-arm, and report the change.
  function goPending(entry) {
    closeHandle(entry);
    schedule(entry);
  }

  function tryArm(entry) {
    if (entry.watcher || disposed) return;
    let present = false;
    try {
      present = !!exists(entry.root);
    } catch {
      present = false;
    }
    if (!present) return;
    let w;
    try {
      w = watch(entry.root, { recursive: true }, (eventType, filename) => {
        if (entry.watcher !== w) return;
        if (eventType === 'rename') {
          let present2 = false;
          try {
            present2 = !!exists(entry.root);
          } catch {
            present2 = false;
          }
          if (!present2) return goPending(entry);
        }
        if (isIgnored(filename)) return;
        schedule(entry);
      });
    } catch {
      return;
    }
    if (!w) return;
    entry.watcher = w;
    if (typeof w.on === 'function') {
      w.on('error', () => {
        if (entry.watcher === w) goPending(entry);
      });
    }
    schedule(entry);
  }

  function ensureInterval() {
    if (interval || !entries.size || disposed) return;
    interval = setInterval(() => {
      for (const entry of [...entries.values()]) if (!entry.watcher) tryArm(entry);
    }, rearmMs);
    if (interval && typeof interval.unref === 'function') interval.unref();
  }

  function stopIntervalIfIdle() {
    if (interval && !entries.size) {
      clearInterval(interval);
      interval = null;
    }
  }

  function drop(entry) {
    entries.delete(entry.key);
    closeHandle(entry);
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    batch = batch.filter((d) => d !== entry.dir);
  }

  function set(dirs) {
    if (disposed) return;
    const wanted = new Map();
    for (const d of Array.isArray(dirs) ? dirs : []) {
      if (typeof d !== 'string' || !d) continue;
      const key = normPath(d);
      if (!wanted.has(key)) wanted.set(key, d);
    }
    for (const entry of [...entries.values()]) if (!wanted.has(entry.key)) drop(entry);
    for (const [key, dir] of wanted) {
      if (entries.has(key)) continue;
      const entry = { key, dir, root: path.join(dir, '.workflow'), watcher: null, timer: null };
      entries.set(key, entry);
      tryArm(entry);
    }
    ensureInterval();
    stopIntervalIfIdle();
  }

  // Closes the watcher of `dir` and of every watched folder under it, and
  // forgets them (no re-arm) until a later set() lists them again. Call it
  // before removing or renaming a folder: a live recursive watch blocks that
  // on Windows.
  function close(dir) {
    if (typeof dir !== 'string' || !dir) return;
    const key = normPath(dir);
    for (const entry of [...entries.values()]) {
      if (entry.key === key || isUnder(key, entry.key)) drop(entry);
    }
    stopIntervalIfIdle();
  }

  function dispose() {
    disposed = true;
    for (const entry of [...entries.values()]) drop(entry);
    if (interval) clearInterval(interval);
    interval = null;
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = null;
    batch = [];
  }

  return { set, close, dispose };
}

module.exports = { createFeatureWatcher };
