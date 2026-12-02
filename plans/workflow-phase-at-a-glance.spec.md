# Spec: Workflow phase at a glance

## Problem
The user drives most agents through the workflow skills (brainstorm → plan → work → review → handoff), often many at once across worktrees. Command Center shows *status* (busy, idle, needs-input) but not *where each agent is in the workflow*: which feature it is on, which phase, how many steps are left. Today that means opening each terminal or the Docs panel and reading the plan, which costs attention, the scarce resource the product is built around (PRODUCT.md, principle 1).

On top of that, the documents the skills generate are scattered over top-level `plans/` and `reviews/` folders in every repo, mixed per kind rather than per feature, next to the project's own files.

## Approach
Two slices, in order, released the same day (plugin first, then the app). Effort: L (slice 1: M, slice 2: M)

### Slice 1 — All generated docs under `.workflow/<slug>/`
Workflow plugin:
- Every generated doc moves to one folder per feature, with fixed file names: `.workflow/<slug>/spec.md`, `plan.md`, `acceptance.md`, `review*.md`, `handoff.md`. The plugin's own `.workflow/state/` and `.workflow/memory/` stay where they are; slugs `state`, `memory` and `archive` are reserved.
- Clean cut: skills read and write only `.workflow/`. Existing `plans/` and `reviews/` folders are ignored and stay untouched; nothing is migrated.
- Per-project git setting in the plugin's existing project config, `.workflow/config.json` (`scripts/lib/config.js`): `docs: local` (default; all of `.workflow/` gitignored) or `docs: committed` (only `.workflow/state/` and `.workflow/memory/` gitignored, feature folders committed). The plugin keeps the matching `.gitignore` lines.
- Every skill that takes a plan or spec path (plan, work, review, triage, handoff, deepen-*, prime, auto) accepts the new paths, and "newest plan" lookups search `.workflow/*/plan.md`.
- Plugin hook scripts that hardcode `plans/` are in scope and named in the plan (added): `scripts/chat-mode-guard.js` (chat mode may write only `.workflow/*/spec.md`, nothing else under `.workflow/`), `scripts/plan-view.js` and `scripts/lib/plan-view.js` (HTML views next to each `.md` in the feature folder), `scripts/lib/doc-view.js` (stop skipping `.workflow`, but still skip `state/` and `memory/`), `scripts/session-start.js` (newest plan lookup). About 136 `plans/` references across 31 plugin files to sweep.

Command Center:
- Docs panel default folders change from `['plans', 'reviews']` (`docs.js:34`) to the feature folders under `.workflow/`, each treated as its own folder in the existing list (reuses `groupDocs`, `renderer/docs-view.mjs:16`, and the `resolveDoc` realpath guard, `docs.js:199`). `state/`, `memory/` and `archive/` are not listed as features. Projects with custom folders keep them.
- Archive works per feature: Archive moves `.workflow/<slug>/` to `.workflow/archive/<slug>/` (reuses the move and name-clash rules, `docs.js:369`, `docs.js:387`).
- The Docs filter matches the feature folder name as well as the file name, e.g. `foo/plan.md` (added).
- `/cc-manage`: a new worktree is a fresh checkout and lacks gitignored or uncommitted files, so when a feature folder already exists for the slice the skill copies `.workflow/<slug>/` into the worktree before spawning the session. It always copies, in both git modes; it never commits or pushes.

### Slice 2 — Phase and progress on the agent row
Contract: the feature folder is the unit. Its `plan.md` (else `spec.md`) carries one line under the title: `Phase: brainstorm | plan | work | review | done`. Each skill writes the phase it enters when it starts (brainstorm → `brainstorm`, plan → `plan`, work → `work`, review → `review`); only triage or handoff after a clean review writes `done`. Command Center counts `- [x]` / `- [ ]` under `## Steps` itself.

Command Center:
- Main process watches `.workflow/` of each live agent's cwd (reuse the `fs.watch` + poll-floor pattern from the git watcher, `main.js:671`).
- Sleeping (dormant) rows read the phase once when the row is drawn, without a watcher (added).
- Per agent it picks the newest feature folder whose phase is not `done` and sends `{ phase, slug, path, done, total }` to the renderer.
- Sidebar: the existing second line (`renderer/sidebar.js:97`) keeps the branch or custom label and adds the phase after it: `feat/foo · work 4/9` (spec only or no steps → phase only). The sidebar filter still matches the branch. Quiet styling per DESIGN.md; the status dot and the needs-you band stay the loudest thing.
- Stage bar: the active agent's feature slug; clicking it opens that feature's plan in the Docs panel.

Why the doc is the contract: it survives app restarts and resumed sessions, works outside Command Center, stays human-readable, and needs no new channel from skills to the app. A live `/command` ping was rejected for v1: it is lost on restart and does nothing outside CC.

## Value
Value: the one user can tell which feature, phase and step count each agent is at from its sidebar row, without opening its terminal or the Docs panel; generated docs stop cluttering each repo's top level.
Measure: after about two weeks of normal use, the user picks which agent to open from the row alone and rarely opens Docs just to check progress — drop the row text if it is still opened just to check progress, or if the row text gets ignored.

## Success criteria
Slice 1
- `/workflow:brainstorm` writes `.workflow/<slug>/spec.md`, `/workflow:plan` writes `.workflow/<slug>/plan.md`, review and handoff write into the same folder; no skill writes to `plans/` or `reviews/`.
- `/workflow:work` with no path picks the newest `.workflow/*/plan.md` with unchecked steps.
- In chat mode, brainstorm can write `.workflow/<slug>/spec.md`, and a write to any other file under `.workflow/` is blocked (added).
- The read-only HTML view of a spec or plan appears next to it in its feature folder (added).
- With `docs: local` (or no `docs:` key), `git status` shows nothing under `.workflow/`; with `docs: committed`, feature folders show as untracked or changed and `state/` and `memory/` do not.
- A session `/cc-manage` starts in a new worktree for a feature whose folder already exists can open that feature's docs, in both git modes, and `/cc-manage` made no commit or push.
- The Docs panel, with default folders, lists docs grouped per feature folder, does not list `state/`, `memory/` or `archive/` as features, and Archive moves the whole feature folder to `.workflow/archive/<slug>/`.
- Typing a feature slug in the Docs filter finds that feature's docs (added).
- A project with custom Docs folders shows exactly the same list as before.

Slice 2
- An agent working through `.workflow/foo/plan.md` shows `<branch> · work n/m` on its sidebar row, and `n` updates within about a second of a step being ticked.
- A feature folder with only `spec.md` shows `brainstorm` (or `plan`) with no count.
- A feature marked `Phase: done`, or a worktree with no `.workflow/` feature folders, shows only the branch, as today.
- A sleeping row shows its phase and progress too; after an app restart, every row shows the same phase and progress as before, without any skill running (added).
- Clicking the slug in the stage bar opens that feature's plan in the Docs panel.
- Dark and light themes both render the second line legibly; the needs-input band remains visually dominant.

Both
- The changed workflow skills and hook scripts have evals/tests covering the new paths and the `Phase:` line.
- `npm test` and `npm run typecheck` pass; behaviour verified in the running app.

## Out of scope
- Migrating or moving existing `plans/` and `reviews/` content (clean cut).
- Phone app display — later, on the same contract.
- One-click "next step" button — later, on the same contract.
- Skills pinging Command Center live via `/command`.
- `/cc-manage` committing or pushing a feature folder.
- Manual pinning of a feature to an agent; more than one active feature per agent on the row.
- Parsing the terminal or transcript for phase.

## Decisions
- cut `/cc-manage` copying `.workflow/<slug>/` into new worktrees — rejected: kept for starting sessions on an existing feature folder; always copy, never commit or push.
- addition phase and progress on sleeping rows — accepted: every row is dormant after a restart, so the restart criterion needs it.
- addition Docs filter matches the feature folder name — accepted: with fixed file names every plan is `plan.md`.
- addition plugin hook scripts (`chat-mode-guard.js`, `plan-view.js`, `lib/doc-view.js`, `session-start.js`) in slice 1 — accepted: they hardcode `plans/`; chat-mode guard narrowed to `.workflow/*/spec.md`.
- git setting lives in `.workflow/config.json`, default `local` — accepted.
- phase joins the branch on the row's second line rather than replacing it — accepted.
- fixed file names (`plan.md`) over slug-prefixed — accepted.
- phase written on skill start; `done` only by triage or handoff after a clean review — accepted.
- release plugin and app the same day, plugin first — accepted.

## Open questions
- Where does the workflow plugin source repo live? (Not `claude-plugin-dno`, which holds only a README; the installed copy is `~/.claude/plugins/cache/dno-claude/workflow/0.21.0`.) Needed to name the skill and script files to change.
- With `docs: committed`, do `.workflow/config.json` and `.workflow/rules.md` get committed too?

## Log
- 2026-12-02 Brainstormed — approach A (row + stage link, plan file `Phase:` line as contract), effort M
- 2026-12-02 Brainstormed — added slice 1: all generated docs under `.workflow/<slug>/` (folder per feature, git mode per project, clean cut); phase contract moves to the feature folder; effort L
- 2026-12-02 Deepened — verdict go, 0 cut, 3 added, 6 answered
