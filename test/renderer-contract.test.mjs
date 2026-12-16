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

// Manual "In review" status (renderer/agent-review.mjs): settable from the
// row's Set status menu, drawn in Finished Lavender, and on a sleeping row its
// word must win over SLEEPING (same specificity, so it has to come later).
test('the In review status has a menu entry, a lavender square and state word, and wins on sleeping rows', () => {
  const sidebar = read('renderer/sidebar.js');
  const css = read('renderer/style.css');
  assert.match(sidebar, /label: 'In review', icon: statusDot\('st-review'\), action: \(\) => forceStatus\(id, REVIEW\)/);
  assert.match(sidebar, /rowShell\(id, d, dormantDotClass\(d\)\)/);
  assert.match(read('renderer/dashboard.js'), /dot \$\{st === 'dormant' \? dormantDotClass\(x\) : st\}/);
  assert.match(css, /\.dot\.in-review \{\s*background: var\(--st-unseen\);/);
  assert.match(css, /\.dot\.dormant\.in-review \{\s*background: transparent;\s*box-shadow: inset 0 0 0 1px var\(--st-unseen\);/);
  assert.match(css, /\.menu svg\.st-dot\.st-review \{\s*color: var\(--st-unseen\);/);
  const sleeping = css.indexOf(".agent:has(.dot.dormant) .agent-state::after");
  const review = css.search(/\.agent:has\(\.dot\.in-review\) \.agent-state::after \{\s*content: 'in review';\s*color: var\(--st-unseen\);/);
  assert.ok(sleeping > -1 && review > sleeping, 'the in-review state word rule must follow the sleeping one');
});

// Regression: resume() hands spawn() an explicit field list; without inReview
// a resumed agent came back BUSY and the spawn-time persist erased the mark.
test('resume() carries the In review mark into spawn()', () => {
  const agents = read('renderer/agents.js');
  const body = agents.slice(agents.indexOf('export function resume('), agents.indexOf('export function resume(') + 900);
  assert.match(body, /inReview: d\.inReview/);
});
