// Pure helpers for the workflow phase shown on an agent row (no DOM, no
// electron), so they run under `node --test` (test/agent-phase.test.mjs). The
// cache and the requests behind them live in phase-cache.mjs.
//
// Each agent tracks one feature, shaped
//   { mode: 'slug', slug } | { mode: 'new', since: <epoch ms> } | { mode: 'none' }
// on the live agent and on its dormant record.

const RESERVED = ['archive', 'state', 'memory', 'views', 'yagni'];
const MAX_SLUG = 80;
// eslint-disable-next-line no-control-regex
const ILLEGAL_CHARS = /[/\\<>:"|?*\x00-\x1f]/;
const DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * The same rule as `isValidSlug` in workflowphase.js (a CommonJS main-process
 * module the renderer cannot require). test/agent-phase.test.mjs checks that
 * the two agree; change them together.
 * @param {unknown} s
 * @returns {boolean}
 */
export function isValidSlug(s) {
  if (typeof s !== 'string' || s.length === 0 || s.length > MAX_SLUG) return false;
  if (ILLEGAL_CHARS.test(s)) return false;
  if (s.startsWith('.') || s.endsWith('.') || s.endsWith(' ')) return false;
  if (RESERVED.includes(s.toLowerCase())) return false;
  if (DEVICE_NAME.test(s.split('.')[0].trimEnd())) return false;
  return true;
}

/**
 * A feature value from anywhere (saved record, spawn opts) as a clean one.
 * Missing or malformed → None; New without a usable `since` → since = now.
 * @param {unknown} v
 * @param {number} now epoch ms
 * @returns {{ mode: 'slug', slug: string } | { mode: 'new', since: number } | { mode: 'none' }}
 */
export function normalizeFeature(v, now) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { mode: 'none' };
  const f = /** @type {Record<string, unknown>} */ (v);
  if (f.mode === 'slug' && isValidSlug(f.slug)) return { mode: 'slug', slug: /** @type {string} */ (f.slug) };
  if (f.mode === 'new') {
    return { mode: 'new', since: typeof f.since === 'number' && Number.isFinite(f.since) ? f.since : now };
  }
  return { mode: 'none' };
}

/**
 * The options of the "Track feature" chooser for one folder: its features in
 * the given order with `done` ones last, then New (pin the first one created),
 * then None. The option matching `current` is marked `checked`. No features →
 * null, meaning there is nothing to choose and the caller uses New unasked.
 * @param {{ slug: string, phase: string | null }[] | null | undefined} features
 * @param {{ mode: string, slug?: string } | null | undefined} current
 * @returns {({ mode: 'slug', slug: string, phase: string | null, checked: boolean } | { mode: 'new' | 'none', checked: boolean })[] | null}
 */
export function trackOptions(features, current) {
  if (!Array.isArray(features) || features.length === 0) return null;
  const open = features.filter((f) => f.phase !== 'done');
  const done = features.filter((f) => f.phase === 'done');
  return [
    ...[...open, ...done].map((f) => ({
      mode: /** @type {const} */ ('slug'),
      slug: f.slug,
      phase: f.phase ?? null,
      checked: current?.mode === 'slug' && current.slug === f.slug,
    })),
    { mode: 'new', checked: current?.mode === 'new' },
    { mode: 'none', checked: current?.mode === 'none' },
  ];
}

/**
 * `phase done/total` of a feature state (the result of workflowPhase): either
 * part alone when the other is missing, '' when both are.
 * @param {{ phase?: string | null, done?: number, total?: number } | null | undefined} state
 * @returns {string}
 */
export function phaseProgress(state) {
  if (!state) return '';
  const rest = [];
  if (state.phase) rest.push(state.phase);
  if (typeof state.total === 'number' && state.total > 0) rest.push(`${state.done ?? 0}/${state.total}`);
  return rest.join(' ');
}

/**
 * What follows the label on an agent row, in two parts so the row can
 * ellipsize the slug and keep the progress whole: `slug` and `progress`
 * (`[phase] [done/total]`). The slug is left out when the row shows the branch
 * and the branch's last `/` segment is the slug (the label already says it);
 * with a custom label, no branch, or any other branch it is shown. Nothing to
 * say (no feature, `done`, or only the slug) gives two empty strings.
 * @param {{
 *   label?: string | null,
 *   branch?: string | null,
 *   slug?: string | null,
 *   state?: { phase?: string | null, done?: number, total?: number } | null,
 * }} p `label` is what the row shows; `state` is the result of workflowPhase
 * @returns {{ slug: string, progress: string }}
 */
export function rowPhase({ label, branch, slug, state }) {
  const none = { slug: '', progress: '' };
  if (!state || !slug || state.phase === 'done') return none;
  const progress = phaseProgress(state);
  if (!progress) return none;
  const custom = !!label && label !== branch;
  const endsWithSlug = !!branch && !custom && branch.split('/').pop() === slug;
  return { slug: endsWithSlug ? '' : slug, progress };
}

/**
 * True if `cwd` is `dir` itself or nested under it. Path strings only (no fs
 * access from the renderer); separators and case are normalized, so mixed
 * slashes and Windows' case-insensitive paths still match.
 * @param {string | null | undefined} cwd
 * @param {string | null | undefined} dir
 * @returns {boolean}
 */
export function isUnderDir(cwd, dir) {
  if (!cwd || !dir) return false;
  const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const c = norm(cwd);
  const d = norm(dir);
  return c === d || c.startsWith(`${d}/`);
}
