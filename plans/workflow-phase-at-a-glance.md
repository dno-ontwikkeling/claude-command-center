# Workflow phase at a glance

Base: e72b16addd038a02c8984b22ec6548a3f712ca28

Spec: `plans/workflow-phase-at-a-glance.spec.md`. Companion plugin plan: `C:\projects\AI\claude-plugin-workflow\plans\workflow-docs-folder.md` (moves generated docs to `.workflow/<slug>/` and writes the `Phase:` line). Release the plugin first, this app the same day.

## Goal
The user drives most agents through the workflow skills, many at once across worktrees. Command Center shows each agent's status but not where it is in the workflow, so checking progress means opening terminals or the Docs panel, which spends attention, the resource the product is built around (PRODUCT.md, principle 1). The workflow plugin now writes every generated doc to `.workflow/<slug>/` with a `Phase:` line; this plan makes the app follow: each session tracks one feature (picked when the session starts, passed by `/cc-manage`, or pinned automatically to the first feature it creates), every agent row, live or sleeping, shows that feature's phase and step count, the stage bar links to its plan, the Docs panel lists feature folders by default, and `/cc-manage` carries an existing feature folder into a new worktree.

Value: the user can tell which feature, phase and step count each agent is at from its sidebar row, without opening its terminal or the Docs panel; generated docs stop cluttering each repo's top level. Measure: after about two weeks of normal use, the user picks which agent to open from the row alone and rarely opens Docs just to check progress — drop the row text if it is still opened just to check progress, or if the row text gets ignored.

## Success criteria
Docs panel (slice 1)
- [ ] With default folders (`['.workflow/*']`), the Docs panel lists one group per feature folder under `.workflow/`, labelled with the slug; folders named `archive`, `state`, `memory`, `views`, `yagni`, dot-folders and folders without `spec.md` or `plan.md` are not features. `plans/` and `reviews/` are no longer listed by default.
- [ ] Archived features appear in one Archived section after all features, each doc shown as `<slug>/<file>`.
- [ ] Archive on a feature's doc moves the whole `.workflow/<slug>/` to `.workflow/archive/<slug>/`; a clash gets ` (2)` appended to the whole folder name (`v1.2-fix` → `v1.2-fix (2)`); Restore moves it back under a free name. Nothing is overwritten; a locked file gives an alert naming the feature and leaves the folder in place.
- [ ] The picker label, the trash confirmation and error messages name a feature doc as `<slug>/<file>`.
- [ ] Typing a feature slug in the Docs filter finds that feature's docs, archived ones included; in other folders the filter still matches the file name only.
- [ ] `resolveDoc` refuses `.workflow/state/x.md`, `.workflow/archive/x.md` (no slug), `.workflow/foo/sub/x.md`, `.workflow/foo/archive/x.md`, `..` in any form, dot-folders, and a junction at `.workflow`, `.workflow/<slug>` or `.workflow/archive` pointing outside.
- [ ] `normalizeFolders` accepts `.workflow/*`, rejects other `*` patterns, and rejects `.workflow` or `.workflow/<x>` entries alongside the token. Saving the Folders overlay unchanged on a default project leaves `projects.json` byte-identical.
- [ ] With more than 1000 feature docs, `listDocs` returns the newest 1000.
- [ ] A project with custom Docs folders shows exactly the same list as before.

Tracked feature
- [ ] Starting a session from the desktop (worktree picker, Create branch, sidebar "+", dashboard New agent, dashboard create workspace) in a folder that has features asks "Track feature" in a modal: each feature with its phase (`done` ones last), "New — pin the first one created" (default, Enter) and "None"; a folder without features asks nothing and uses New. Escape or a click outside starts nothing (a worktree made by Create branch stays and is listed). A double click starts exactly one agent. The modal scrolls and works by keyboard with 60 features.
- [ ] A session started by `/cc-manage` tracks the feature it passes to `spawn` (`{"slug": …}` when the row continues an existing feature folder, else `{"new": true}`), without a question; the `spawn` reply and `main.log` name it.
- [ ] Phone spawns and `/command` spawns without `feature` track None and never show a modal; the reply arrives within the 5 s timeout.
- [ ] `/command` `spawn` refuses, before anything spawns, a slug that is empty, over 80 characters, contains `/ \ < > : " | ? *` or NUL, starts with `.`, ends with `.` or a space, is `..`, a reserved name in any case (`archive`, `state`, `memory`, `views`, `yagni`) or a Windows device name (`CON`, `NUL`, `COM1`…). `workflow:phase` from the renderer with such a slug returns null and reads nothing.
- [ ] A session on New pins the first feature whose `spec.md` or `plan.md` was created (birth time) at or after `since − 2 s`; another agent editing or ticking an older feature in the same folder does not pin it. Only live agents pin; Resume of a New record sets `since` to the resume time; choosing New in "Track feature…" sets `since` to that moment, so a wrong pin is not picked again.
- [ ] Live and sleeping rows have "Track feature…" in their menu to change or clear the tracked feature; the choice survives Sleep, Resume (desktop and phone) and an app restart.
- [ ] Saved records without `feature` (from before this change) or with a malformed one load as None without errors, and their menu offers "Track feature…".
- [ ] Archiving a tracked feature, then restoring it as `foo (2)`, leaves the row with only its label, and "Track feature…" offers `foo (2)`.

Row and stage bar (slice 2)
- [ ] A row tracking `foo` with `.workflow/foo/plan.md` at `Phase: work`, 4 of 9 ticked, shows `feat/foo · work 4/9`; when the branch does not end with the slug (main folder, workspace, custom label), it shows `<label> · foo work 4/9`. "Ends with" means the branch's last `/` segment equals the slug, so `feat/seafood` tracking `food` shows `feat/seafood · food work 1/3`. The slug is always in the row's tooltip.
- [ ] `n` updates within about a second of a step being ticked, for a live agent in a git worktree, in a non-git workspace, and when `.workflow/` was created after the session started.
- [ ] Spec only → phase only (`brainstorm`); `plan.md` without a `Phase:` line → `4/9`; `Phase: done`, no tracked feature, a missing or archived feature folder → only the label, as today.
- [ ] Sleeping rows show the same phase and progress; after an app restart every row shows it, with no flicker on later polls and no `Unknown directory` in `main.log`.
- [ ] Renaming a row, or `git switch` in its terminal, updates the label and keeps the phase; the sidebar filter matches the label and slug, not the phase word.
- [ ] Clicking the stage bar Feature opens that feature's `plan.md` (else `spec.md`) in the Docs panel; when the project's folders exclude `.workflow/*` or `.md`, an alert says so and no other doc is shown.
- [ ] Forget with "delete folder" on a worktree, and dashboard Forget workspace with delete, whose `.workflow/` is watched remove the folder completely (no leftover from an open watcher).
- [ ] The packaged app (`npm run dist`) starts without `Cannot find module` in `main.log`; a test checks that every local file `main.js` requires is in `package.json` `build.files`.
- [ ] Writes under `.workflow/state/` or `.workflow/memory/` send no `workflow:changed`.
- [ ] At the narrowest sidebar width, a long label ellipsizes and the phase stays whole; dark and light themes both render it legibly; the needs-input band stays visually dominant.

`/cc-manage`
- [ ] For a worktree row whose feature folder exists, `/cc-manage` copies it into the new worktree without overwriting, keeps it out of `git status` in local mode (via `info/exclude` when the base ref does not ignore `.workflow/`), passes the slug to `spawn`, and never runs `git add`, `git commit` or `git push`. Project-folder and workspace rows get no copy.

Both
- [ ] `npm test` and `npm run typecheck` pass; behaviour verified in the running app.

## Out of scope
- Plugin changes (paths, `Phase:` line, chat mode, gitignore): companion plugin plan.
- Migrating, moving or listing by default the existing `plans/` and `reviews/` content (clean cut; add them under Folders… if wanted).
- Saving a worktree's local-mode `.workflow/<slug>/` before the worktree is removed: local docs go with the worktree; use `docs: committed` to keep them.
- Phone app display — later, on the same contract.
- One-click "next step" button — later, on the same contract.
- Skills pinging Command Center live via `/command`.
- `/cc-manage` committing or pushing a feature folder.
- More than one tracked feature per agent.
- Parsing the terminal or transcript for phase.

## Decisions
- The feature folder is the unit; its `plan.md` (else `spec.md`) carries `Phase: brainstorm | plan | work | review | done`. `plan.md` wins entirely: no `Phase:` there means no phase word, even if `spec.md` has one. The app counts checkboxes; skills never write counts.
- Each agent tracks one feature (user choice, 2026-12-02), replacing "newest feature": `feature: { mode: 'slug' | 'new' | 'none', slug?, since? }` on the agent and its dormant record. New pins the first feature whose `spec.md`/`plan.md` birth time ≥ `since − 2 s` (user choice, 2026-12-02: created, not merely written, so other agents' edits don't steal the pin; the slack covers coarse timestamps). Agents in the same folder can track different features.
- Who gets which mode (user choices, 2026-12-02): desktop sessions → the chooser; `/cc-manage` → `{"slug"}` when the row continues an existing feature folder, else `{"new": true}`; phone spawns and `/command` without `feature` → None; saved records without or with a malformed `feature` → None, normalized in `loadDormant`. Only live agents pin; Resume and choosing New reset `since`.
- `spawn` over `/command` takes an optional `feature`: `{"slug": "<slug>"}` or `{"new": true}`; one shared `isValidSlug` in `workflowphase.js` (Windows-illegal characters, leading dot, trailing dot or space, reserved names case-insensitively, device names, ≤ 80 chars) is used by `ccommand.js` and by every `workflow:*` handler.
- The chooser lives in a desktop-only `startSession()` helper (`renderer/start-session.js`) that every desktop spawn site calls; `remoteCommands.spawn` (`renderer/agents.js:594-599`), shared by the phone and `/command` under a 5 s timeout (`main.js:1221`), never awaits it. It is its own modal overlay, not `openMenu` (no checked state, no promise, needs a visible anchor: `renderer/modals.js:10-75`).
- `resume()` copies restore fields by hand (`renderer/agents.js:256-262`) and `spawn()` copies a fixed set from `restore` (`renderer/agents.js:207-226`): both carry `feature`.
- A feature is a non-dot folder directly under `.workflow/`, not named `archive`, `state`, `memory`, `views` or `yagni`, holding `spec.md` or `plan.md` (content rule, so new plugin folders don't show up as features).
- Docs default is `['.workflow/*']` only (user choice, 2026-12-02). `docs:list` keeps returning the configured folders with the token, so the Folders overlay edits the real config; `groupDocs` expands the token from the listed docs' `folder` values (`.workflow/<slug>`).
- Archived features live in `.workflow/archive/<slug>/`, not in each feature's own `archive/`. Folders get their own clash helper (no extension split), not `freeName` (`docs.js:369`).
- Row text: `<label> · <phase> n/m`, with the slug added after the separator when the branch does not end with it (user choice, 2026-12-02). Row DOM: the second line becomes a flex container of `.agent-label` and `.agent-slug` (both ellipsize) and `.agent-progress` (`phase n/m`, `flex-shrink: 0`), so a long slug is cut before the progress (review round 2); `a.labelEl` points at `.agent-label` so `refreshAgentGit` (`renderer/agent-git.mjs:27`) no longer wipes the phase; `data-name` is built from `rowLabel(x)` plus the slug (`renderer/sidebar.js:99`).
- Phase state is cached in a renderer `Map` keyed by `cwd|slug` (`renderer/phase-cache.mjs`, depends on `state.js` only), refreshed per key (single request in flight; a trigger during it re-runs the request once) on boot, `workflow:changed`, the 15 s poll, and track/resume/sleep — never on draw, since `renderSidebar` rebuilds every row on each poll (`renderer/dashboard.js:19-25`). Kept off the agent objects so it is never persisted (`renderer/state.js:137`) or sent to the phone (`renderer/remote-sync.mjs:12-42`).
- `workflow:features` / `workflow:phase` / `workflow:pin` take `{ dir, cwd, … }` like `worktree:remove` and accept `isKnownDir(cwd)` or a cwd that `isRegisteredWorktreeOf(dir, cwd)` confirms for the known project `dir` (`main.js:922-926`, `worktreecheck.js:58-60`), caching only positive results per `dir|cwd`, so sleeping worktree rows work after a restart and the renderer still cannot read arbitrary folders.
- Watching: its own watcher map (`featurewatch.js`), fed by the same `watch:set` list as git (`renderer/app.js:33-39`), so non-git workspaces are covered. One recursive `fs.watch` on `<dir>/.workflow`; events under `state/`/`memory/` dropped; null `filename` → treat as a change; root `rename` or `'error'` → close and mark pending; pending and not-yet-existing roots re-armed by a 1 s existence check (cheap for ~40 dirs), and arming a root reports it as changed, so the first `spec.md` (which creates `.workflow/`) shows within about a second; 150 ms debounce per root; `workflow:changed { dirs: [] }`. Never watch the worktree folder itself.
- Close the `.workflow` watcher of a folder before `worktree:remove`, before `workspaces:remove` with `deleteFolder` (`main.js:806-815`), and before renaming anything that contains it; a recursive watch blocks renaming or removing the watched folder on Windows, but not renaming its children.
- `/cc-manage` copies the plan's own feature folder (by path) into worktree rows only, never overwriting (`cp -rn`), adds `.workflow/` to the worktree's `info/exclude` when `git check-ignore` says it is not ignored, and passes `{"slug"}` only for a row whose slug equals the copied folder, else `{"new": true}`, so each slice tracks the feature its own brainstorm or plan creates (user choice, 2026-12-02).
- New main-process files must be added to `package.json` `build.files`, which lists every file one by one (`package.json:32-64`).
- `npm run typecheck` covers only `preload.js` and `types/ipc.d.ts` (`tsconfig.typecheck.json:16`), so renderer steps verify with their node tests and `npm test`.

## Steps
- [x] Step 1: Docs listing and guard for the `.workflow/*` token, tests first. In `test/docs.test.js`: `normalizeFolders` accepts `.workflow/*`, rejects `*`, `plans/*`, `.workflow/**`, `.workflow/*/x`, and `.workflow/*` with `.workflow/foo`; `normalizeFolders([])` and an unset project return `['.workflow/*']`; `listDocs` expands the token (`folder: '.workflow/foo'`, `rel: '.workflow/foo/plan.md'`), applies the feature rule (skips `archive`, `state`, `memory`, `views`, `yagni`, dot-folders, folders without `spec.md`/`plan.md`, and root files like `rules.md`), lists `.workflow/archive/<slug>/*` as `archived: true` under `folder: '.workflow/<slug>'`, and returns the newest 1000 when over the cap (sort before cap); `resolveDoc` accepts both forms and refuses every path in the guard criterion, including junctions. Update tests and the e2e fixture that pin `['plans', 'reviews']`. Then implement in `docs.js`. — files: docs.js, test/docs.test.js, scripts/e2e-docs/fixture.js — verify: `node --test test/docs.test.js`
  - note: existing tests pinning the old defaults: `test/docs.test.js:78-82,110,128,164`; fixture `scripts/e2e-docs/fixture.js:17-25,43` (spec-flow-analyzer).
  - note: today the caps apply in directory order before the sort (`docs.js:167`, `docs.js:180`); keep the per-dir cap but collect then sort before the total cap.
- [x] Step 2: Archive and restore a whole feature folder, tests first: `archiveDoc` on `.workflow/foo/plan.md` moves the folder to `.workflow/archive/foo/` and returns the doc's new `rel`; a clash → `foo (2)`; `v1.2-fix` twice → `v1.2-fix (2)`; restore with `.workflow/foo` present → free name; a junctioned `.workflow/archive` → refused; a rename failure (simulate EPERM via an injected `rename`) → `ok: false` with the feature name, folder unchanged; trash/open/reveal/browser still act on the single file. Implement in `moveDoc` (`docs.js:387`) with a folder clash helper and the realpath nesting checks. — files: docs.js, test/docs.test.js — verify: `node --test test/docs.test.js`
  - note: renaming a child of a watched folder is fine on Windows; only the watched root is locked (framework-docs-researcher: libuv `src/win/fs-event.c` opens only the root with `FILE_SHARE_DELETE`).
- [x] Step 3: Docs panel per feature, tests first. In `test/docs-view.test.mjs`: with folders `['.workflow/*']`, `groupDocs` returns one group per feature labelled by slug, newest first, then one Archived section whose docs carry `<slug>/<file>` labels; `filterDocs` matches `<slug>/<file>` for `.workflow/` docs only (`test/docs-view.test.mjs:92-95` still passes); a `docLabel(d)` helper returns `<slug>/<file>` for feature docs and the file name otherwise. Then use `docLabel` in `renderer/docs-panel.js` (picker label `:57-59`, `:117`, trash confirm `:399`), show the token as "Workflow features" in the Folders overlay, and update the "plans and reviews" copy. — files: renderer/docs-view.mjs, renderer/docs-panel.js, renderer/docs-folders.js, renderer/index.html, renderer/app.js, test/docs-view.test.mjs — verify: `node --test test/docs-view.test.mjs`
  - note: stale copy at `renderer/index.html:104,436`, `renderer/docs-folders.js:56`, `renderer/docs-panel.js:11-12`, `renderer/app.js:19` (spec-flow-analyzer).
- [x] Step 4: `workflowphase.js`, tests first: `isValidSlug(s)` (the slug rule in Decisions: every case in the `/command` criterion refused, `foo`, `Mijn feature é` and `v1.2-fix` accepted); `readPhase(md)` (strip BOM and `\r`; `Phase:` case-insensitive, optionally `**Phase:**`, first word only, before the first `## `; unknown words → null); `countSteps(md)` (`[-*] [ xX]` at any indent, from `## Steps` until the next `## `, `###` does not end it, code fences skipped → `{ done, total }`); `listFeatures(cwd)` (feature rule from Step 1, each with `{ slug, phase }`, `done` ones last); `featureState(cwd, slug)` → `{ slug, phase, rel, done, total }` from `plan.md` (else `spec.md`), null for an invalid slug or a missing or archived feature; `firstFeatureSince(cwd, sinceMs)` → the feature whose `spec.md`/`plan.md` birth time is the earliest at or after `sinceMs − 2000`, or null — an older feature whose file is only modified after `sinceMs` does not count. Async fs, files over 2 MiB, unreadable files and dangling links skipped, never throws; a slug with spaces or non-ASCII round-trips. — files: workflowphase.js, test/workflowphase.test.js — verify: `node --test test/workflowphase.test.js`
  - note: `fs.Stats.birthtimeMs` is the NTFS creation time on Windows; `git checkout`/`switch` and `cp` create new files, so a feature brought in by a branch switch or a `/cc-manage` copy counts as created (Node `fs.Stats` docs; accepted with the New rule).
- [x] Step 5: Feature watcher, tests first: `featurewatch.js` exports `createFeatureWatcher({ watch, exists, onChange, debounceMs, rearmMs })` with `set(dirs)`, `close(dir)` (closes every watcher at or under `dir`) and `dispose()`; tests with a fake `watch` and fake timers cover: arm only when `<dir>/.workflow` exists, re-arm within one `rearmMs` (1 s) when it appears later, arming reports the dir as changed, events under `state/`/`memory/` ignored (backslash and mixed case), null `filename` counts, root `rename` and `'error'` → closed and pending, 150 ms debounce per root, batched `onChange(dirs)`, `set` closes dirs no longer listed, `close` before a remove leaves no open handle. — files: featurewatch.js, test/featurewatch.test.js — verify: `node --test test/featurewatch.test.js`
  - note: recursive watch holds one handle on the watched root only; delete of the root becomes delete-pending and reports `rename` on Node ≥ 22; a watcher never survives recreation; `persistent: false` does not release the handle; `filename` is relative with backslashes and can be null after a buffer overflow (framework-docs-researcher: libuv `fs-event.c`, watchpack `watchEventSource.js`, nodemon #2192, chokidar #1281).
- [x] Step 6: Main, preload, types and packaging, tests first: a new `test/build-files.test.js` asserts every local module `main.js` (and the modules it requires) loads appears in `package.json` `build.files` — it fails until `workflowphase.js` and `featurewatch.js` are added. Then `ipcMain.handle('workflow:features', { dir, cwd })`, `('workflow:phase', { dir, cwd, slug })` and `('workflow:pin', { dir, cwd, since })` → the Step 4 functions, behind a guard that accepts `isKnownDir(cwd)` or `isRegisteredWorktreeOf(dir, cwd)` for a known project `dir` (positive results cached per `dir|cwd`) and `isValidSlug` for `slug`, returning null otherwise; `watch:set` also feeds `createFeatureWatcher`, whose `onChange` sends `workflow:changed { dirs }`; `worktree:remove` and `workspaces:remove` (with `deleteFolder`) call `close(path)` before removing; preload exposes `workflowFeatures`, `workflowPhase`, `workflowPin`, `onWorkflowChanged`. — files: main.js, preload.js, types/ipc.d.ts, package.json, test/build-files.test.js — verify: `node --test test/build-files.test.js && npm run typecheck && npm test`
  - note: `isKnownDir` only knows projects, workspaces and cwds spawned this run (`main.js:241-258`); sleeping worktree cwds fail it after a restart; `isRegisteredWorktreeOf(dir, wtPath)` needs the project folder (`worktreecheck.js:58-60`, `main.js:926`).
  - note: `build.files` lists every main-process file by name (`package.json:32-64`), so a missing entry only fails in the packaged app (spec-flow-analyzer, second pass).
- [x] Step 7: Tracked feature on the agent and `spawn`, tests first. In `test/ccommand.test.js`: `spawn` accepts an optional `feature` (`{"slug": <isValidSlug>}` or `{"new": true}`); every invalid slug in the `/command` criterion, other shapes and extra keys are refused before the trust write or the renderer call; without `feature` the renderer args still deep-equal `{ dir, cwd, prompt, kind }` (`test/ccommand.test.js:101,162`), with it they include `feature`; the reply and the `main.log` line name it. A new pure `normalizeFeature(v, now)` in `renderer/agent-phase.mjs` (missing or malformed → `{ mode: 'none' }`) tested in `test/agent-phase.test.mjs`. Then the renderer stores `feature` on the agent (`spawn` opts, `renderer/agents.js:68`) and in the dormant record (`record()`, `renderer/state.js:108-121`), normalizes it in `loadDormant` (`renderer/state.js:144-149`), carries it through `resume()` (`renderer/agents.js:256-262`) and `spawn()`'s restore copy (`renderer/agents.js:207-226`), sets `since` to now on Resume of a New record, and `remoteCommands.spawn` (`renderer/agents.js:594-599`) maps `{"new"}` → New, `{"slug"}` → that slug, absent → None. — files: ccommand.js, test/ccommand.test.js, types/ipc.d.ts, renderer/agent-phase.mjs, renderer/agents.js, renderer/state.js, test/agent-phase.test.mjs — verify: `node --test test/ccommand.test.js test/agent-phase.test.mjs && npm run typecheck`
  - note: `checkArgs` runs every schema key, so the `feature` validator must accept `undefined` (`ccommand.js:46-55`); `hooks/cc.js` passes args through unchanged (`hooks/cc.js:106-120`, covered by `test/cc-cli.test.js:107-118`).
- [x] Step 8: "Track feature" chooser, tests first: pure `trackOptions(features, current)` in `renderer/agent-phase.mjs` (features with phase, `done` last, then New (default), then None, current one marked; empty list → `null`, meaning don't ask) in `test/agent-phase.test.mjs`; a static test in `test/renderer-contract.test.mjs` that no renderer module except `renderer/agents.js` and `renderer/start-session.js` calls `spawn(` and that `remoteCommands.spawn` does not import `start-session.js`. Then a `#track-overlay` modal (list with keyboard navigation and scroll, Enter = New, Escape or outside click = cancel and start nothing) and `startSession(dir, cwd, branch, isMain)` in `renderer/start-session.js`, guarded against a second call while open; every desktop spawn site uses it (`renderer/worktree.js` existing row and Create branch path, `renderer/sidebar.js:366-372`, `renderer/dashboard.js:186,301`); live and dormant row menus get "Track feature…" (dormant next to Rename, `renderer/sidebar.js:184-188`), where choosing New sets `since` to now. — files: renderer/agent-phase.mjs, renderer/start-session.js, renderer/worktree.js, renderer/sidebar.js, renderer/dashboard.js, renderer/index.html, renderer/dom.js, renderer/style.css, test/agent-phase.test.mjs, test/renderer-contract.test.mjs — verify: `node --test test/agent-phase.test.mjs test/renderer-contract.test.mjs && npm test`
  - note: `openMenu` has no checked state or promise, needs a visible anchor and closes silently on outside click (`renderer/modals.js:10-75`); the worktree picker is hidden when a row is clicked (`renderer/worktree.js:172`), so the chooser is its own overlay; `index.html` and `dom.js` must change together (`test/renderer-contract.test.mjs:10-18`).
- [x] Step 9: Phase on rows and New pinning, tests first: in `test/agent-phase.test.mjs`, `rowPhase({ label, branch, slug, state })` → `''` for null, `done` or missing; `'work 4/9'` when the branch's last `/` segment equals the slug; `'foo work 4/9'` otherwise (`feat/seafood` + `food` → `'food work 1/3'`); `'brainstorm'` for spec only; `'4/9'` without a phase. Then `rowShell` (`renderer/sidebar.js:80`) renders `.agent-label` + `.agent-phase`, sets `a.labelEl` to the label span, builds `data-name` from the label and slug, adds the slug to the tooltip, for live and dormant rows; a renderer `Map` cache keyed by `cwd|slug` (`refreshPhase(dir, cwd, slug)` next to `refreshAgentGit`, one request in flight per key) updates spans in place on `workflow:changed`, the 15 s poll (`renderer/app.js:74`), track, resume and sleep; on the same triggers each live agent in New mode calls `workflowPin(dir, cwd, since)` and, on a hit, switches to that slug and persists. Muted styling from DESIGN.md tokens, `flex-shrink: 0` on the phase. — files: renderer/agent-phase.mjs, renderer/agent-git.mjs, renderer/sidebar.js, renderer/app.js, renderer/style.css, test/agent-phase.test.mjs — verify: `node --test test/agent-phase.test.mjs && npm test`
- [x] Step 10: Stage bar Feature: a `#sb-feature-seg` "Feature" segment shows the active agent's slug and phase; clicking calls a new `openDocAt(rel)` export in `renderer/docs-panel.js` that opens the panel on that doc; when `listDocs` does not include the `rel` (folders without `.workflow/*`, or no `.md`), it shows the Docs alert ("Add Workflow features under Folders…") instead of another doc. Hidden when the agent tracks nothing. — files: renderer/index.html, renderer/dom.js, renderer/stage.js, renderer/docs-panel.js, renderer/style.css — verify: `node --test test/renderer-contract.test.mjs && npm test`
- [x] Step 11: `/cc-manage` copies the feature folder and passes the feature, content test first: in `test/skills-content.test.js` assert step 5 copies the plan's own `.workflow/<slug>/` into worktree rows only with a no-overwrite copy, runs `git check-ignore` and appends `.workflow/` to `$(git -C "<folder>" rev-parse --git-path info/exclude)` when needed, puts `"feature": {"slug": "<slug>"}` in the `spawn` JSON only when the row's slug equals the copied folder and `"feature": {"new": true}` otherwise, reports the tracked feature per row, and contains no `git add`, `git commit` or `git push`. Then update `skills/cc-manage/SKILL.md` and the `spawn` op in the README's `/command` section. — files: skills/cc-manage/SKILL.md, test/skills-content.test.js, README.md — verify: `node --test test/skills-content.test.js`
- [x] Step 12: Docs: README (Docs panel default `.workflow/*`, feature groups and archive, tracked feature, chooser and "Track feature…", who gets which mode, row phase, stage bar Feature, local docs leaving with their worktree) and PRODUCT.md (Operating Context). — files: README.md, PRODUCT.md — verify: `npm test`
- [ ] Step 13: Verify in the running app with the `run` skill (`npm start`), after installing the 0.22.0 plugin. Check:
  - Row: a worktree tracking `foo` (`Phase: work`, 2/5) shows `feat/foo · work 2/5`; ticking updates within about a second; `Phase: done` clears it; a main-folder agent shows `main · foo work 2/5`.
  - Chooser: from the worktree picker, Create branch, sidebar "+" and dashboard; New in a fresh worktree, then `/workflow:brainstorm` → pinned within about a second; another agent ticking an older feature in the same folder does not pin it; Escape starts nothing; double click starts one agent; a non-git workspace updates live.
  - Tracking: "Track feature…" on a live and a sleeping row; Sleep → Resume (desktop and phone) keeps it; restart with 5+ sleeping rows keeps phases, no flicker, no `Unknown directory` in `main.log`.
  - Spawns: `/cc-manage` on a 2-row plan → one row tracks the continued feature, the other pins its new one; `git -C <worktree> status --porcelain` empty; a phone spawn shows no modal and tracks None.
  - Forget with delete on a watched worktree and on a watched workspace → folders fully gone.
  - Docs: groups per feature, slug filter, archive + restore with a clash, a locked-file alert; custom-folder project unchanged; stage bar Feature opens the plan, and alerts on a project without `.workflow/*`.
  - Packaged: `npm run dist`, start the built app, no `Cannot find module` in `main.log`.
  - Narrowest sidebar, dark and light screenshots. A main-folder row tracking a long slug (e.g. `workflow-phase-at-a-glance`) cuts the label and slug, never `work n/m`; the stage bar Feature keeps `phase n/m` whole; "Track feature…" → None on the active agent hides the stage bar Feature at once.
  — files: (none) — verify: `npm test && npm run typecheck`

## Follow-ups
From review round 2 (2026-12-03, `.workflow/state/review-findings.md`); not fixed on this branch.
- Chooser focus: capture the opener before the features request so closing the modal returns focus to the row (F11).
- `workflowCwdAllowed`: short-TTL negative cache, so a tracked sleeping row whose worktree was removed outside the app does not spawn `git worktree list` every 15 s (F12).
- Worktree / workspace removal: keep a `removing` set in main.js and filter it out of `featureWatcher.set`, so a `watch:set` during the removal cannot re-arm the recursive watch (F14). Watch for it in Step 13's Forget-with-delete check.
- `/cc-manage`: copy the feature folder only when `<planSlug>` follows the row slug rule (lowercase ASCII letters, digits, `-`), since it is substituted into a shell command (F15).
- Chooser: ignore `e.repeat` on Enter (F16).
- Linux CI: `test/workflowphase.test.js` real-birthtime test and `test/featurewatch.test.js` fixed-sleep real-watch test have not run on ubuntu-latest yet; inject `stat` / poll instead of sleeping if they flake (F20).

## Risks
- A recursive `fs.watch` blocks renaming or removing its watched root on Windows → close it in `worktree:remove` and `workspaces:remove` before deleting, never watch the worktree folder itself, and re-arm by a 1 s existence check (Steps 5–6; framework-docs-researcher).
- `resolveDoc` is the one path guard for every doc read and action; the token and whole-folder moves widen it → Steps 1–2 test `..`, reserved names, nested dirs and junctions, and moves keep realpath nesting.
- `workflow:*` IPC and `/command` `spawn` take a slug from outside → one `isValidSlug`, plus the folder guard with registered worktrees only; null or a refusal otherwise (Steps 4, 6, 7).
- Main-process stalls: the Docs poll stats every feature file every second, and phase reads and pin checks run per agent → async fs, 2 MiB cap, per-key dedupe and a cache refreshed on change, not on draw.
- New main-process files missing from `build.files` crash only the packaged app → `test/build-files.test.js` (Step 6) and the `npm run dist` check (Step 13).
- A desktop modal on the shared spawn path would block phone and `/command` spawns past their 5 s timeout → the chooser lives only in `startSession()`, enforced by a static test (Step 8).
- Local-mode docs are deleted with their worktree (Forget with delete, `/cc-clean-worktrees`) → accepted by the user; README says to use `docs: committed` to keep them.
- New auto-pin picks the wrong feature when two sessions in one folder create features at the same moment, or a branch switch brings one in → correct it with "Track feature…", which resets `since`.
- Default change hides `plans/` and `reviews/` in every project on defaults, including this repo's in-flight plans → accepted clean cut; README tells how to add them back under Folders….
- Plugin and app out of step on release day → plugin first; until the app lands the Docs panel shows `plans/` but the skills write `.workflow/`.

## Log
<!-- appended by /workflow:work: one entry per completed step -->
- 2026-12-02 Deepened — 21 criteria, 5 steps, 4 risks, 7 notes
- 2026-12-02 Deepened — 9 criteria, 0 steps, 3 risks, 5 notes
- 2026-12-02 Step 1 — done
  red: docs.test.js 20 of 91 failing (DEFAULT_FOLDERS still ['plans','reviews'], token, feature rule, archive, cap, guard and junction tests)
  green: ℹ pass 89 / ℹ fail 0 / ℹ skipped 2 (file-symlink tests need admin; junction tests ran)
  verify: node --test test/docs.test.js → exit 0
  learning: docs.js reuses workflowphase.isValidSlug as its feature-slug rule (one slug rule); childReal() refuses a junction to a sibling as well as outside; a default config is dropped on save, so projects.json stays byte-identical
- 2026-12-02 Step 4 — done
  red: Cannot find module ../workflowphase, then stub failing on real assertions ('AssertionError: archive', 'CON')
  green: ℹ pass 38 / ℹ fail 0
  verify: node --test test/workflowphase.test.js → exit 0
  learning: firstFeatureSince takes an injectable stat (birth times cannot be set portably); lstat only, so links at a feature or its files are never followed
- 2026-12-02 Step 5 — done
  red: 21 of 22 failing against a no-op stub
  green: ℹ pass 22 / ℹ fail 0 (stable over 3 runs, incl. one real-fs test)
  verify: node --test test/featurewatch.test.js → exit 0
  learning: timers looked up at call time, so node:test mock.timers drives it without injection; close(dir) uses ccpaths isUnder
- 2026-12-02 Step 2 — done
  red: archiveDoc on .workflow/foo/plan.md returned '.workflow/foo/archive/plan.md', expected '.workflow/archive/foo/plan.md' (6 of 8 new tests failing)
  green: ℹ pass 97 / ℹ fail 0 / ℹ skipped 2
  verify: node --test test/docs.test.js → exit 0
  learning: moveFeature runs whenever resolveDoc returns a slug; rename is an optional last parameter (tests only); freeFolderName keeps the whole name as stem
- 2026-12-02 Step 3 — done
  red: new groupDocs/docLabel/archiveKey/filterDocs tests → AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal
  green: ℹ pass 29 / ℹ fail 0
  verify: node --test test/docs-view.test.mjs → exit 0
  learning: the single Archived section uses folder `.workflow/*`, so the panel keys expansion via archiveKey(doc); live groups are headed by slug so their rows show the file name only; docs.js docName(r) names feature docs `<slug>/<file>` in every error message
- 2026-12-03 Step 6 — done
  red: build-files.test.js: + actual [ 'workflowphase.js' ] - expected [] (reachable from main.js via docs.js, not in build.files)
  green: build-files.test.js ℹ pass 3 / ℹ fail 0
  verify: node --test test/build-files.test.js && npm run typecheck && npm test → exit 0 (598 tests, 596 pass, 0 fail, 2 skipped; re-run after Step 11's content tests went green)
  learning: build.files needs a require-graph reachability test, not a list diff; workflow:* handlers resolve null when refused, workflow:pin resolves the slug string
- 2026-12-03 Step 7 — done
  red: ccommand.test.js feature tests → AssertionError: Expected values to be strictly deep-equal; agent-phase.test.mjs → ERR_MODULE_NOT_FOUND renderer/agent-phase.mjs
  green: ℹ tests 44 / pass 44 / fail 0
  verify: node --test test/ccommand.test.js test/agent-phase.test.mjs && npm run typecheck → exit 0
  learning: renderer cannot require workflowphase.js, so agent-phase.mjs mirrors isValidSlug and a test checks both agree on samples; main.log echoes the feature only when valid (refused slugs may hold control characters)
- 2026-12-03 Step 11 — done
  red: five new cc-manage content tests failed (no copy, no info/exclude, no "feature": in spawn JSON, `git push -u` prose matched /git (add|commit|push)/)
  green: skills-content.test.js 21 pass / 0 fail (after Step 7 added `feature` to ARG_SCHEMA.spawn)
  verify: node --test test/skills-content.test.js → exit 0
  learning: Step 11's heredoc-key test depends on Step 7's ARG_SCHEMA; skill/README files are CRLF in the working tree
- 2026-12-03 Step 12 — done
  red: — (docs-only step, no testable behaviour)
  green: — (diff and stale-mention grep checked)
  verify: npm test → exit 0 (598 tests, 596 pass, 0 fail, 2 skipped)
  learning: only stale default mention was README's Docs Folders bullet and PRODUCT.md Operating Context; scripts/e2e-docs/README.md keeps a historical plans/ pointer
- 2026-12-03 Step 8 — done
  red: SyntaxError: '../renderer/agent-phase.mjs' does not provide an export named 'trackOptions'; contract test: spawn() callers 'dashboard.js','sidebar.js','worktree.js' where only 'start-session.js' expected
  green: node --test test/agent-phase.test.mjs test/renderer-contract.test.mjs → 13 pass / 0 fail
  verify: … && npm test → exit 0 (604 tests, 602 pass, 0 fail, 2 skipped)
  learning: chooser ignores pointer input for 350 ms after opening so a double click's second click can't cancel or pick; chooseFeature() is shared by startSession and "Track feature…" (with `always` for folders without features); modal not DOM-tested — check by hand in Step 13 (60 features, keyboard, scroll)
- 2026-12-03 Step 9 — done
  red: rowPhase against a stub: + 'stub' - 'foo work 4/9'
  green: test/agent-phase.test.mjs ℹ tests 16 / pass 16 / fail 0
  verify: node --test test/agent-phase.test.mjs && npm test → exit 0 (610 tests, 608 pass, 0 fail, 2 skipped)
  learning: phase cache, refreshPhase, refreshAllPhases and pinNewAgents live in agent-git.mjs; the sidebar repaints spans in place via onPhaseChanged; a custom label (label ≠ branch) always shows the slug; dormant cwds are added to the watch list
- 2026-12-03 Step 10 — done
  red: renderer-contract 'every ID in renderer/dom.js exists in renderer/index.html' listed missing 'sb-feature-seg', 'sb-feature'
  green: renderer-contract ℹ pass 3 / fail 0
  verify: node --test test/renderer-contract.test.mjs && npm test → exit 0 (608 pass, 0 fail, 2 skipped)
  learning: stage.js and agent-git.mjs import each other, so stage.js subscribes to onPhaseChanged on its first updateStageBar() call, not at module top level (TDZ); the segment hides when the cache has nothing to open
- 2026-12-03 Step 13 — waiting: workflow plugin 0.22.0 not released (installed 0.21.0; plugin origin/main at 0.21.0); run Step 13 after installing it
- 2026-12-03 Reviewed — round 1 (partial: js-ts and ui-ux reviewers missing), 7 open
- 2026-12-03 Reviewed — round 2 (all reviewers: 5 core + js-ts + ui-ux), 10 shown, 11 below threshold, 8 false positives dropped
- 2026-12-03 Triage — fixed F1-F7, parked F8 and seven below-threshold findings under Follow-ups, skipped F9 (renderer keeps its own done-last order; the IPC result order is not a contract) and F10 (the alias names the docs.js concept)
  red: test/phase-cache.test.mjs → ERR_MODULE_NOT_FOUND renderer/phase-cache.mjs; agent-phase.test.mjs → does not provide an export named 'isUnderDir'; mutation (re-run lines removed) → 3 of 5 phase-cache tests fail
  green: npm test → ℹ tests 618 / ℹ pass 618 / ℹ fail 0; npm run typecheck → exit 0; static check: all renderer named imports resolve
  learning: renderer/state.js loads under node --test, so renderer modules that only touch window.api at call time can be tested with a fake window.api; the phase cache moved to renderer/phase-cache.mjs, which removes the stage.js ↔ agent-git.mjs cycle and its deferred subscription
- 2026-12-03 Step 13 — blocked: workflow plugin 0.22.0 not installed (installed 0.21.0; plugin origin/main still 0.21.0, no v0.22 tag; feat/workflow-docs-folder at 35fd9d5)

- 2026-12-03 F8 — resolved (user choice): the seven generated `plans/*.html` views are untracked and `plans/*.html` is in .gitignore; the files stay on disk
