// Pure helpers for the docs viewer panel: grouping and filtering the picker
// list, change detection for the poll, and the sandboxed iframe document.
// No DOM, no electron imports, so it can be unit-tested; docs-panel.js renders it.

/** Picker heading for a configured folder: '.' is the project root. */
export function folderLabel(folder) {
  return folder === '.' ? 'Root' : folder.charAt(0).toUpperCase() + folder.slice(1);
}

/** The config token that stands for every feature folder under .workflow/. */
export const WORKFLOW_TOKEN = '.workflow/*';
const WORKFLOW_PREFIX = '.workflow/';

const baseName = (rel) => rel.slice(rel.lastIndexOf('/') + 1);
const isFeatureDoc = (d) => d.folder.startsWith(WORKFLOW_PREFIX);

/** How a doc is named in the picker, filter and messages: `<slug>/<file>` for a feature doc, else the file name. */
export function docLabel(d) {
  return isFeatureDoc(d) ? `${d.folder.slice(WORKFLOW_PREFIX.length)}/${baseName(d.rel)}` : baseName(d.rel);
}

/** Key of the picker's Archived section a doc belongs to: one shared section for all features. */
export function archiveKey(d) {
  return isFeatureDoc(d) ? WORKFLOW_TOKEN : d.folder;
}

const newestFirst = (a, b) => b.mtimeMs - a.mtimeMs;

// The token expands to the feature folders found among the listed docs: one group
// per feature (newest first), then one Archived section for all archived features.
function featureGroups(list, folders) {
  const taken = new Set(folders);
  const docs = list.filter((d) => isFeatureDoc(d) && !taken.has(d.folder));
  const bySlug = new Map();
  for (const d of docs) {
    if (d.archived) continue;
    if (!bySlug.has(d.folder)) bySlug.set(d.folder, []);
    bySlug.get(d.folder).push(d);
  }
  const groups = [...bySlug].map(([folder, items]) => {
    items.sort(newestFirst);
    return { folder, archived: false, label: folder.slice(WORKFLOW_PREFIX.length), docs: items };
  });
  groups.sort((a, b) => newestFirst(a.docs[0], b.docs[0]) || a.label.localeCompare(b.label));
  const archived = docs.filter((d) => d.archived).sort(newestFirst);
  if (archived.length) groups.push({ folder: WORKFLOW_TOKEN, archived: true, label: 'Archived', docs: archived });
  return groups;
}

/**
 * @param {{ rel: string, folder: string, archived: boolean, mtimeMs: number, size: number }[]} list
 * @param {string[]} folders the project's configured folders, in display order
 * @returns {{ folder: string, archived: boolean, label: string, docs: typeof list }[]}
 *   one group per folder, its Archived group right after it, newest first, empty groups omitted.
 *   The `.workflow/*` token becomes one group per feature (labelled by slug, newest first)
 *   and then a single Archived section, at the token's place in `folders`.
 */
export function groupDocs(list, folders) {
  const groups = [];
  for (const folder of folders) {
    if (folder === WORKFLOW_TOKEN) {
      groups.push(...featureGroups(list, folders));
      continue;
    }
    for (const archived of [false, true]) {
      const docs = list.filter((d) => d.folder === folder && d.archived === archived).sort(newestFirst);
      if (docs.length) groups.push({ folder, archived, label: archived ? 'Archived' : folderLabel(folder), docs });
    }
  }
  return groups;
}

/** The doc to open by default: the newest one that is not archived, or null. */
export function newestDoc(list) {
  let newest = null;
  for (const d of list) if (!d.archived && (!newest || d.mtimeMs > newest.mtimeMs)) newest = d;
  return newest;
}

/**
 * Case-insensitive match on the file name only (not the folder); a feature doc under
 * .workflow/ matches on `<slug>/<file>`. Blank query keeps everything.
 */
export function filterDocs(list, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return list;
  return list.filter((d) => docLabel(d).toLowerCase().includes(q));
}

/** Changes whenever a file is added, removed, renamed, archived, modified or resized. */
export function docsSignature(list) {
  return list.map((d) => `${d.rel}|${d.archived}|${d.mtimeMs}|${d.size}`).join('\n');
}

const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

const BASE_CSS = `
html { background: var(--bg); color: var(--fg); }
body {
  margin: 0 auto;
  max-width: 78ch;
  padding: 20px 24px 48px;
  background: var(--bg);
  color: var(--fg);
  font: 14px/1.6 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif;
  overflow-wrap: anywhere;
}
h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.4em 0 0.5em; font-weight: 600; }
h1 { font-size: 1.7em; margin-top: 0; padding-bottom: 0.3em; border-bottom: 1px solid var(--border); }
h2 { font-size: 1.35em; padding-bottom: 0.25em; border-bottom: 1px solid var(--border); }
h3 { font-size: 1.15em; }
h4, h5, h6 { font-size: 1em; }
p, ul, ol, blockquote, table, pre { margin: 0 0 1em; }
ul, ol { padding-left: 1.6em; }
a { color: var(--select); text-decoration: none; }
a:hover { text-decoration: underline; }
hr { border: 0; border-top: 1px solid var(--border); margin: 1.5em 0; }
blockquote { padding: 0 1em; color: var(--muted); border-left: 3px solid var(--border); }
code, pre { font-family: 'Cascadia Mono', Consolas, monospace; font-size: 0.9em; }
code { background: var(--elevated); padding: 0.15em 0.35em; border-radius: 4px; }
pre { background: var(--elevated); border: 1px solid var(--border); border-radius: 6px; padding: 12px 14px; overflow-x: auto; }
pre code { background: none; padding: 0; }
pre.plain { white-space: pre-wrap; background: none; border: 0; padding: 0; font-size: 0.95em; }
table { border-collapse: collapse; display: block; overflow-x: auto; }
th, td { border: 1px solid var(--border); padding: 6px 12px; text-align: left; }
th { background: var(--elevated); font-weight: 600; }
img { max-width: 100%; }
ins { color: var(--add); }
del { color: var(--del); }
`;

/** A token is a custom property name with a value that cannot leave its declaration. */
function rootDeclarations(tokens) {
  return Object.entries(tokens ?? {})
    .filter(([name, value]) => /^--[a-z0-9-]+$/.test(name) && typeof value === 'string')
    .filter(([, value]) => !/[<>{};\r\n]/.test(value))
    .map(([name, value]) => `${name}: ${value.trim()};`)
    .join(' ');
}

/**
 * Full document for the sandboxed iframe's srcdoc. The body html is placed as-is.
 * @param {string} html rendered document body
 * @param {Record<string, string>} tokens theme CSS variables, e.g. { '--bg': '#fff' }
 */
export function buildFrame(html, tokens) {
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">` +
    `<base target="_blank">` +
    `<style>:root { ${rootDeclarations(tokens)} }${BASE_CSS}</style>` +
    `</head><body>${html}</body></html>`
  );
}
