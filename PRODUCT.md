# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(Electron desktop app on Windows; the renderer is plain HTML/CSS/JS ES modules with no framework and no build step.)

## Users

One user: the developer who built it. They run many Claude Code agents at once across projects and git worktrees on one Windows PC. The app runs full-screen in long sessions and gets glanced at often.

## Product Purpose

Launch and monitor many Claude Code agents from one window. The main job is triage at a glance: see which agent needs you (needs-input, finished, error), then jump into its live terminal. Terminal work comes second to that.

Success: you never miss an agent that is waiting on you, and switching to it is instant.

## Positioning

Status comes from Claude Code lifecycle hooks, not from scraping terminal output, so the status dots are accurate. The same agents are also reachable from a paired phone app.

## Operating Context

- Projects and workspaces (git worktrees) live in a sidebar list. Each agent has a status dot with ten states: busy, idle, needs-input, rate-limited, done, unseen, error, dead, dormant, and in-review (the one manual, sticky state, for work waiting on a third-party review).
- The stage shows the selected agent's xterm.js terminal and a git action bar: open in editor, fetch, pull, diff, find, Docs. The Docs button toggles a panel on the right of the terminal that renders the agent folder's docs (.md and .html): the workflow features under .workflow/<slug>/ by default (one group per feature, plus an Archived section), or the folders chosen per project or workspace, each with its archive/ as a collapsed Archived group. Its ⋮ menu archives or restores, opens in VS Code, shows in Explorer or moves to the Recycle Bin the shown doc, and edits the folder list. It never opens by itself.
- Agents are driven through the workflow plugin (0.22.0 or later), whose docs live in `.workflow/<slug>/`. Each agent tracks one feature (chosen at start, changeable from its menu), and its row shows that feature's phase and step count (`<label> · <phase> n/m`); the stage bar's Feature segment opens its plan. Local-mode docs go away with their worktree.
- Overlays: settings (General, Terminal, Notifications, Remote), worktree picker, confirm, prompt, smart-prompts manager.
- Agent menu: Rename, Sleep/Resume, Forget. List filter: All / Active / Sleeping.
- Supporting features: diff viewer, Docs panel, sounds and notifications, remote pairing.
- Default roots: Settings → General sets a Worktrees folder and a Workspaces folder; new worktrees go in `<Worktrees folder>/<repo>/<feature>`, new workspaces in `<Workspaces folder>/<name>`, and the folder pickers start there.
- Two bundled Claude Code skills steer the app from inside a session it launched: `/cc-manage` turns a plan into worktrees or workspaces with a running session each, and `/cc-clean-worktrees` removes merged, idle or orphaned worktrees with their sessions. Both confirm before they change anything and talk to the app through the local `/command` endpoint (config, spawn, forget).

## Capabilities and Constraints

- Every existing feature must stay.
- Dark and light themes have equal priority.
- The Content-Security-Policy allows only `'self'` for scripts and styles, so fonts and icons must be bundled locally.
- Renderer DOM IDs are wired from JS modules in `renderer/`.
- There are no DOM tests.

## Brand Commitments

Name: "Command Center". No logo, colors or voice are fixed.

## Product Principles

1. Attention is the scarce resource. An agent that needs you must stand out; everything else stays quiet.
2. Accurate over decorative. Status shown is status known.
3. The terminal is the work surface. Chrome around it recedes.
4. Built for long sessions. Nothing should fatigue the eye or demand attention without reason.
