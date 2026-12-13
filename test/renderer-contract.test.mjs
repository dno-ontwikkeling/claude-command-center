import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// The renderer has no DOM tests. This guards the wiring instead: every element
// renderer/dom.js looks up by ID must still exist in index.html, so a markup
// restructure can't silently drop a button the JS listens on.
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('every ID in renderer/dom.js exists in renderer/index.html', () => {
  const dom = read('renderer/dom.js');
  const html = read('renderer/index.html');
  const ids = [...dom.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(ids.length > 50, `expected the full ID map, found ${ids.length}`);
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const missing = ids.filter((id) => !htmlIds.has(id));
  assert.deepEqual(missing, []);
});

// The "Track feature" chooser is desktop-only. Every desktop spawn goes through
// startSession() (renderer/start-session.js); only agents.js (which defines
// spawn and uses it for resume and for phone and /command spawns) and
// start-session.js may call spawn() themselves, and agents.js must never import
// the chooser: remote spawns run under a 5 s timeout and cannot wait on a modal.
test('only agents.js and start-session.js call spawn(); agents.js does not import start-session.js', () => {
  const dir = new URL('../renderer/', import.meta.url);
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const callers = readdirSync(dir)
    .filter((f) => /\.(js|mjs)$/.test(f))
    .filter((f) => /(^|[^\w.$])spawn\(/.test(strip(read(`renderer/${f}`))))
    .sort();
  assert.deepEqual(callers, ['agents.js', 'start-session.js']);
  assert.doesNotMatch(read('renderer/agents.js'), /start-session/);
});

test('the #track-overlay chooser exists with listbox semantics', () => {
  const html = read('renderer/index.html');
  assert.match(html, /id="track-overlay"/);
  assert.match(html, /id="track-list"[^>]*role="listbox"/);
});

// Without a linkHandler, xterm answers a click on an OSC 8 hyperlink (how Claude
// Code prints links) with a confirm() dialog whose OK is blocked by our
// window-open handler, so the link never opens.
test('terminal OSC 8 links open externally and show their target on hover', () => {
  const agents = read('renderer/agents.js');
  assert.match(agents, /linkHandler:[\s\S]*?activate:[^\n]*window\.api\.openExternal\(uri\)/);
  assert.match(agents, /linkHandler:[\s\S]*?hover:[^\n]*el\.title = uri/);
});
