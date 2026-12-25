# Claude Command Center

Minimal desktop app to launch and monitor multiple Claude Code agents from one
window. Each project you add can be launched as a live, interactive terminal,
with a status dot that reflects what the agent is doing right now.

## Features (v1)

- **Saved project list** — add a folder once, click to launch an agent there.
- **Live terminal** — full interactive `claude` session per project (xterm.js +
  PTY). Type as you would in a normal terminal.
- **Agent menu** — every agent has a menu:
  **Rename**, **Sleep** (stop the session but keep it in the list) or
  **Resume**, and **Forget** (stop it and drop it from the list; for a worktree
  you can also delete its folder and branch — the session is stopped first so
  no file stays locked). Clicking a sleeping agent resumes it. Filter the list
  with **All / Active / Sleeping**.
- **Accurate status** — status comes from Claude Code lifecycle hooks, not from
  scraping terminal output:
  - `busy` — agent is working
  - `needs-input` — blocked on a permission / prompt (the one to watch)
  - `idle` — turn finished, waiting for you
  - `dead` — session ended
  - `in-review` — set by hand from the agent's **⋮ → Set status → In review**
    when its work waits on a third-party review (desktop only). It stays
    through Sleep, Resume and restarts, and clears when you send the agent a
    prompt, it starts a tool call, or you pick another status.
- **Docs panel** — a **Docs** button in the stage bar opens a panel beside the
  terminal with the active agent's docs (`.md` and `.html`). Pick one from the
  dropdown (type to filter; the filter also matches a feature's slug); edits
  and new files show up within about a second. Desktop only.
  - **Folders** — `.workflow/*` by default (shown as **Workflow features** in
    the folder list): one group per feature folder `.workflow/<slug>/` (a
    folder holding `spec.md` or `plan.md`; `archive`, `state`, `memory`,
    `views` and `yagni` are not features), newest first, then one **Archived**
    section listing `<slug>/<file>`. `plans/` and `reviews/` are no longer
    listed by default; add them under **⋮ → Folders…** to see them again.
    Folders… picks other folders per project or workspace (for example `docs`,
    or the project root for `README.md` and friends); every worktree of the
    project uses the same list. Any other folder's `archive/` is listed as a
    collapsed **Archived** group. The list is stored with the project in the
    app, so forgetting the project removes it; nothing is written into your
    repo.
  - **Actions** on the shown doc (**⋮**): **Archive** (move into the folder's
    `archive/`; for a feature, the whole feature folder moves to
    `.workflow/archive/<slug>/`) / **Restore** (moves it back under a free
    name), **Open in VS Code**, **Open in browser**,
    **Show in Explorer**, and **Move to Recycle Bin** (asks first). A name
    clash gets a ` (2)` suffix; nothing is ever overwritten or permanently
    deleted. **Open in browser** opens an `.html` doc as is; a `.md` or `.txt`
    doc is first rendered to a page in `%TEMP%\command-center-docs` (one page
    per doc, replaced on each open, never cleaned up).
- **Tracked feature and phase at a glance** — each session tracks one feature
  of the workflow plugin (0.22.0 or later, which writes
  its docs to `.workflow/<slug>/` with a `Phase:` line), so a row shows where
  the work stands without opening the terminal.
  - **Row** — every row reads `<label> · <phase> n/m`: the phase is the
    `Phase:` line of `plan.md` (else `spec.md`) and n/m the ticked/total
    checkboxes under plan.md's `## Steps`. When the branch's last `/` segment
    is not the slug, the slug is added (`<label> · foo work 4/9`). Nothing extra
    shows for phase `done`, no tracked feature, or a missing or archived
    feature. It updates within about a second (a watcher on
    `<folder>/.workflow`).
  - **Choosing the feature** — a desktop start (worktree picker, Create branch,
    sidebar **+**, dashboard New agent or create workspace) asks **Track
    feature** when the folder has features: each feature with its phase, **New**
    (the default) or **None**; Escape starts nothing. A folder without features
    uses New. New pins the first feature whose `spec.md` or `plan.md` is
    created after the session started (2 s slack). `/cc-manage` passes the
    feature itself (an existing one, or New). `/command`
    spawns without `feature` track None. **Track feature…** in a live or
    sleeping row's menu changes or clears it; the choice survives Sleep,
    Resume and restarts.
  - **Stage bar** — its **Feature** segment shows the active agent's slug and
    phase; click it to open that feature's `plan.md` (else `spec.md`) in the
    Docs panel. If the project's Docs folders don't include `.workflow/*`, an
    alert says so.
- **Default folders** — Settings → General has a **Worktrees folder** and a
  **Workspaces folder**. "Create branch" in the worktree picker then opens at
  `<Worktrees folder>/<repo>`, and New workspace opens at the Workspaces
  folder. Either can be left unset; the pickers then behave as before.
- **Steer Command Center from Claude Code** — two bundled skills, installed into
  `~/.claude/skills/` on first start (CC asks first):
  - **`/cc-manage`** turns the plan in a chat into ready sessions: one worktree
    per repo slice under `<Worktrees folder>/<repo>/<feature>` on a new
    `feat/<feature>` branch forked from `origin/<default>` (or a folder under
    the Workspaces folder for work tied to no repo), each with a new session
    whose first prompt is a starting command plus a brief. It shows one table,
    lets you tick which sessions to create, then asks per session which
    workflow command starts it (`/workflow:brainstorm`, `/workflow:plan`,
    `/workflow:auto`, or any other skill you name; without the workflow
    plugin it picks the skill itself). Nothing is created before you approve.
    Sessions continuing an existing feature get its feature folder copied
    into the new worktree (never overwriting; kept out of `git status` via
    `info/exclude`). Local-mode docs (`.workflow/` not committed) are deleted
    with their worktree (**Forget** with delete, `/cc-clean-worktrees`); set
    the workflow plugin's `docs: committed` to keep them.
  - **`/cc-clean-worktrees`** lists every folder under the Worktrees folder as
    merged, idle (no commits for 14 days, or the number you pass), orphaned or
    keep, flags dirty and unpushed ones, and after you confirm removes their
    sessions, the worktrees and, if you choose, the merged branches. A dirty
    worktree needs its own confirmation.

  Both only work in a session Command Center started, and talk to it through
  the local [`/command` endpoint](#command-endpoint). CC updates its own copies
  of the skills after an app update; a copy you edited is left alone.
- **Light / dark theme** — follows OS by default, toggle in the sidebar.
## How status works

On first run the app offers to add lifecycle hooks to `~/.claude/settings.json`.
The hook (`hooks/report.js`) is **env-gated**: it only reports when `CC_PORT`,
`CC_AGENT_ID`, and `CC_SECRET` are set, which the app injects when *it* spawns an
agent. Sessions you open manually in a normal terminal are unaffected.

The local HTTP server binds to `127.0.0.1` and requires the per-run `CC_SECRET`
(sent as an `x-cc-secret` header) and a live `agentId`, so another local process
can't spoof status events.

```
hook event ──> report.js ──POST (x-cc-secret)──> app HTTP server ──> sidebar dot
```

App updates keep the hooks (and the bundled skills) in place; only a real
uninstall removes them.

### `/command` endpoint

The same local server takes `POST /command`, which the bundled skills call
through `hooks/cc.js` (`node "$CC_CLI" <op>`, JSON arguments on stdin). Every
call is authenticated like a status event: a live `agentId` plus that agent's
own `x-cc-secret`, on `127.0.0.1` only. Only a session Command Center started
has those, so a session you open yourself can't call it. Three ops:

- **`config`** — the default folders, the registered projects (with each
  repo's default branch) and workspaces, and the agents (live and sleeping).
- **`spawn`** `{ dir, cwd, prompt, feature? }` — start a session in the background (the
  desktop's active terminal doesn't switch) in a worktree of a registered
  project (or the project's own folder), in a registered workspace, or in an
  existing direct child of the Workspaces folder, which is then registered as a
  workspace. Anything else is refused. The prompt is at most 8,000 characters.
  `feature` is optional: `{"slug": "<slug>"}` makes the session track that
  feature folder, `{"new": true}` the feature its own brainstorm or plan creates;
  without it the session tracks None. The reply names the tracked feature.
- **`forget`** `{ cwd, removeWorktree?, deleteBranch?, force? }` — stop every
  session in a folder, take them off the sidebar and optionally remove the
  worktree and delete its branch. Refused, before anything is stopped, for a
  folder outside the Worktrees and Workspaces folders, a project's main
  folder, and the calling session's own folder (or one that contains it). A
  dirty worktree is only removed with `force`; without it, nothing is removed
  and the sessions stay as sleeping rows. The branch is deleted only when it is
  merged into the repo's `origin/<default>`.

Every call, refusals included, leaves one line in `main.log` with the caller's
agent id, the op, the folder and the outcome; a wrong secret or unknown agent
also logs a warning. Before a spawn, CC pre-accepts Claude Code's "trust this
folder?" prompt for the project and the session folder (it sets
`projects["<path>"].hasTrustDialogAccepted` in `~/.claude.json`, only where
missing): Claude shows that prompt even in bypass mode, and a new session would
otherwise wait on it.

## Security

- **Sessions can start and stop other sessions** through the local
  [`/command` endpoint](#command-endpoint) (the `/cc-manage` and
  `/cc-clean-worktrees` skills). That needs a live agent's own secret, so only
  sessions Command Center launched can call it, and only for the targets and
  guards listed there. With bypass permissions on, such a session can do this
  without a permission prompt, so the skills ask for confirmation themselves
  and every call is logged.

## Stack

- Electron
- `@lydell/node-pty` — PTY-backed child processes (full stdin/stdout control)
- `@xterm/xterm` + `@xterm/addon-fit` — terminal UI
- Plain CSS with custom-property theme tokens (no framework, no build step)

## Run

```bash
npm install
npm start
```

`claude` is resolved from `~/.local/bin/claude(.exe)`, falling back to `PATH`.

## Development

### Architecture

Electron, two processes with a curated IPC bridge (`contextIsolation: true`,
`nodeIntegration: false`, `preload.js` exposes a fixed `window.api`).

- **Main** (`main.js`) — window/lifecycle, IPC handlers, PTY management, the
  localhost hook server, and external-tool launchers. Pure/dependency-free logic
  is split into small, testable modules:
  - `jsonstore.js` — corruption-resistant JSON IO (`readJsonSafe`,
    `writeJsonAtomic`) + `hasShellMeta` path-safety check.
  - `gitinfo.js` — `.git/HEAD` branch reading, project-type detection, and the
    `git` porcelain output parsers.
  - `ccpaths.js` (default folders, path checks), `ccommand.js` (the
    `/command` ops and their guards), `worktreecheck.js` (worktree and
    merged-branch checks), `claudetrust.js` (Claude folder trust),
    `spawnargs.js` (the `claude` command line); `hooks/cc.js` (the CLI the
    skills call) and `hooks/skillsync.js` (installing the skills in `skills/`).
  - `logger.js` — leveled logger, rotating file at `userData/logs/main.log`
    (`CC_LOG_LEVEL` controls verbosity); renderer logs are forwarded here too.
- **Renderer** (`renderer/`) — ES modules. `state.js` holds shared state and a
  small pub/sub (`onAgentsChanged`, `onStatusChanged`) so `agents.js` no longer
  imports the sidebar. The renderer is the source of truth for agents: it mirrors
  the list to main for `/command` and runs its actions (`command:run`).
  Pure helpers are isolated for testing: `diff-parse.mjs` (unified-diff parser),
  `tui-signals.mjs` (terminal-output status classifier), `agent-sync.mjs`
  (agent-list snapshot).
### Testing

Unit tests via Node's built-in runner cover the electron-free modules.
Install first — `--ignore-scripts` skips the Electron download and node-pty
build:

```bash
npm ci --ignore-scripts
npm test        # node --test "test/**/*.test.{js,mjs}"  (Node >= 21)
```

CI (`.github/workflows/ci.yml`) runs the suite on every push and pull request.

### Releasing

Releases are built by GitHub Actions; see [`docs/RELEASING.md`](docs/RELEASING.md)
for how a version is picked and how to turn on Windows code signing.

### Smoke-running a dev build

The installed app and `npm start` share one profile folder
(`%APPDATA%\claude-command-center`) and one single-instance lock: while the
installed app runs, a dev launch exits immediately, and anything a dev build
writes lands in your real profile. Use a throwaway profile:

```bash
npx electron . --user-data-dir=/path/to/scratch-profile
```

### Logging

Runtime logs go to `userData/logs/main.log` (and the console under `npm start`).
Set `CC_LOG_LEVEL=debug` for verbose output.
