'use strict';

const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  Menu,
  clipboard,
  safeStorage,
  powerMonitor,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { execFile } = require('child_process');
const pty = require('@lydell/node-pty');
const log = require('./logger');
const { errMsg } = require('./util');
const hookAuth = require('./hookauth');
const hooksMerge = require('./hooksmerge');
const { createRequestHandler } = require('./hookserver');
const { openInVisualStudio, openInVSCode } = require('./editors');
const { readJsonSafe, writeJsonAtomic, hasShellMeta, hasLeadingDash } = require('./jsonstore');
const ccPaths = require('./ccpaths');
const worktreeCheck = require('./worktreecheck');
const { buildClaudeArgs } = require('./spawnargs');
const { createCommandRunner } = require('./ccommand');
const { ensureTrusted } = require('./claudetrust');
const skillSync = require('./hooks/skillsync');
const { parseServiceAccount, createFcmClient } = require('./fcm');
const { createPushNotifier } = require('./pushnotify');
const { gitBranch, isGitRepo, detectProjectType } = require('./gitinfo');
const {
  execGit,
  runGit,
  worktreeStatus,
  listWorktrees,
  isWorktreeRegistered,
  listBranches,
  listRemoteBranches,
  resolveDiffBase,
} = require('./gitops');
const { createRingBuffer } = require('./ringbuffer');
const { createConnectionHandler, createSizeTracker, createModeTracker } = require('./remoteproto');
const transcript = require('./transcript');
const remotefs = require('./remotefs');
const docs = require('./docs');
const workflowPhase = require('./workflowphase');
const { createFeatureWatcher } = require('./featurewatch');
const { createRemoteServer } = require('./remoteserver');
const { loadOrCreateCert, regenerateCert } = require('./remotecert');
const remoteAuth = require('./remoteauth');
const QRCode = require('qrcode');

// Last-resort handlers so a stray throw/rejection is recorded instead of dying
// silently (or crashing the whole process with no trace).
process.on('uncaughtException', (err) => log.error('uncaughtException', err));
process.on('unhandledRejection', (reason) => log.error('unhandledRejection', reason));

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/** @type {Map<string, import('@lydell/node-pty').IPty>} */
const agents = new Map();
let mainWindow = null;
let serverPort = 0;
// Per-run master secret. Never handed out directly; each agent gets its OWN
// token = HMAC(agentId, master), injected as CC_SECRET. A spawned agent can read
// its own token but can't compute another agent's (that needs the master), so it
// can't forge events for a different agentId — closing agent-to-agent spoofing.
const HOOK_SECRET = crypto.randomBytes(32).toString('hex');
const agentSecret = (id) => hookAuth.agentSecret(HOOK_SECRET, id);

// Remote access (phone app). Every pty chunk is appended to that agent's
// scrollback ring buffer and published on remoteHub as ('data', id, seq, data);
// exits as ('exit', id, info); agent-list snapshots as ('agents', frame). Each
// remote connection (remoteproto.js) subscribes to the hub.
const scrollback = new Map(); // agentId -> ring buffer
const termModes = new Map(); // agentId -> mode tracker (replayed to the phone)
const remoteHub = new EventEmitter();
remoteHub.setMaxListeners(0); // one listener set per connected phone
// One pty has one size: the last-active client (desktop or remote) owns it.
const ptySizes = createSizeTracker();

// Safe IPC to the renderer. A pty can emit data after the window is closed or
// reloaded; `mainWindow?` is still truthy then but its webContents is destroyed,
// so `.send` throws "Object has been destroyed". Guard against that.
function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

const PROJECTS_FILE = path.join(app.getPath('userData'), 'projects.json');
// Workspaces: plain scratch folders (no git / worktree machinery). Launch an
// agent straight in the folder. Kept in their own store + sidebar section.
const WORKSPACES_FILE = path.join(app.getPath('userData'), 'workspaces.json');
// Default roots for new worktrees (<wt-root>/<repo>/<feature>) and workspaces
// (<ws-root>/<name>), set in Settings → General. Folder pickers start there.
const PATHS_FILE = path.join(app.getPath('userData'), 'paths.json');
// In a packaged build the hook script is unpacked from the asar so `node` can
// actually execute it (you cannot run a file from inside the virtual asar).
// Sourced from hookauth.js so eventHasReport's install-detection always
// matches the exact path this app installs, never a duplicated computation
// that could drift out of sync.
const REPORT_SCRIPT = hookAuth.REPORT_SCRIPT;
const CC_CLI_SCRIPT = path.join(path.dirname(REPORT_SCRIPT), 'cc.js');

// Lifecycle events we hook, mapped to the status the agent should report.
const HOOK_EVENTS = {
  SessionStart: 'busy',
  UserPromptSubmit: 'busy',
  PreToolUse: 'busy',
  Notification: 'needs-input',
  Stop: 'idle',
  SessionEnd: 'dead',
};

// ---------------------------------------------------------------------------
// Safe JSON IO (crash/corruption resistant) — readJsonSafe / writeJsonAtomic /
// hasShellMeta live in ./jsonstore.js (electron-free so they can be unit tested).
// ---------------------------------------------------------------------------

// A corrupt store re-throws on every load; loaders run on a 15s poll, so surface
// the blocking dialog only once per file per session (the backup is de-duped in
// backupBadFile). Returns true the first time a given file is reported.
const corruptWarned = new Set();
function warnCorruptOnce(file, title, message) {
  if (corruptWarned.has(file)) return;
  corruptWarned.add(file);
  dialog.showErrorBox(title, message);
}

// ---------------------------------------------------------------------------
// Default roots (paths.json)
// ---------------------------------------------------------------------------

// A corrupt paths.json (already backed up by readJsonSafe) falls back to no
// roots: pickers then behave as before. Logged once, never blocks startup.
let pathsCorruptLogged = false;
function loadPathRoots() {
  const { roots, error } = ccPaths.loadRoots(PATHS_FILE);
  if (error && !pathsCorruptLogged) {
    pathsCorruptLogged = true;
    log.warn('paths', 'paths.json unreadable — default folders unset', error);
  }
  return roots;
}

// A root that is set and still an existing folder, else null.
function usableRoot(root) {
  if (!root) return null;
  try {
    return fs.statSync(root).isDirectory() ? root : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Project persistence
// ---------------------------------------------------------------------------

function loadProjects() {
  try {
    return readJsonSafe(PROJECTS_FILE, []);
  } catch (err) {
    // Corrupt/unreadable store (already backed up). Surface before any caller
    // can save() over it, then re-throw so the mutation is aborted — never
    // return [] here, that is exactly the data-loss path we are fixing.
    warnCorruptOnce('projects', 'Command Center — projects.json unreadable', errMsg(err));
    throw err;
  }
}

// Persist a store, surfacing write failures instead of letting them become a
// silent unhandled rejection in the renderer (the live file stays intact — the
// atomic write leaves it untouched on failure — but the change wasn't saved, so
// tell the user rather than showing unpersisted state as if it stuck).
function persistStore(file, data, label) {
  try {
    writeJsonAtomic(file, data);
  } catch (err) {
    log.error('persistence', `could not save ${label}`, err);
    dialog.showErrorBox(`Command Center — could not save ${label}`, errMsg(err));
    throw err;
  }
}

function saveProjects(projects) {
  persistStore(PROJECTS_FILE, projects, 'projects');
}

function loadWorkspaces() {
  try {
    return readJsonSafe(WORKSPACES_FILE, []);
  } catch (err) {
    warnCorruptOnce('workspaces', 'Command Center — workspaces.json unreadable', errMsg(err));
    throw err;
  }
}

function saveWorkspaces(workspaces) {
  persistStore(WORKSPACES_FILE, workspaces, 'workspaces');
}

// ---------------------------------------------------------------------------
// Known-directory validation (SEC-2) — IPC handlers below take a renderer-
// supplied dir/cwd (git ops, editor/explorer opens, worktree ops). A
// compromised/buggy renderer could otherwise point them at an arbitrary path.
// "Known" means: a registered project root, a registered workspace root, or a
// dir this process has itself spawned a live agent into (a worktree or
// workspace path — see spawnAgent below). The latter is populated at
// agent:spawn time, which always happens (from the real UI flows) before any
// subsequent git/editor IPC call could reference that same cwd — including a
// freshly created worktree, since the renderer spawns an agent into it
// immediately after worktree:create resolves. Entries are intentionally never
// removed on pty exit: deleteWorktree() kills the agent (releasing its cwd's
// file lock) BEFORE calling worktree:remove, so clearing on exit would reject
// that very removal call.
const knownAgentDirs = new Set(); // normalized dirs

function normPath(p) {
  const resolved = path.resolve(String(p));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function rememberAgentDir(dir) {
  try {
    knownAgentDirs.add(normPath(dir));
  } catch {
    /* not a usable path — nothing to remember */
  }
}

function isKnownDir(dir) {
  if (typeof dir !== 'string' || !dir) return false;
  let target;
  try {
    target = normPath(dir);
  } catch {
    return false;
  }
  try {
    if (loadProjects().some((p) => normPath(p.dir) === target)) return true;
    if (loadWorkspaces().some((w) => normPath(w.dir) === target)) return true;
  } catch {
    // Corrupt store: already surfaced via warnCorruptOnce elsewhere. Fall
    // through to the agent-dir check rather than throwing from inside a
    // validation helper.
  }
  return knownAgentDirs.has(target);
}

// ---------------------------------------------------------------------------
// Project type detection cache — gitBranch/isGitRepo/detectProjectType live in
// ./gitinfo.js (electron-free, unit tested). detectProjectType is a synchronous
// depth-3 recursion that blocks the event loop (which also pumps PTY onData/
// onExit), yet a dir's type never changes while the app runs. Cache per dir so
// the projects:list / workspaces:list handlers — including the 15s auto-refresh
// — don't re-walk the tree every call; add/remove handlers invalidate the entry
// so a re-added dir is re-scanned.
const projectTypeCache = new Map();

function detectProjectTypeCached(dir) {
  if (projectTypeCache.has(dir)) return projectTypeCache.get(dir);
  const type = detectProjectType(dir);
  projectTypeCache.set(dir, type);
  return type;
}

function invalidateProjectType(dir) {
  projectTypeCache.delete(dir);
}

// ---------------------------------------------------------------------------
// Claude executable resolution
// ---------------------------------------------------------------------------

function resolveClaude() {
  const bin = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const local = path.join(os.homedir(), '.local', 'bin', bin);
  if (fs.existsSync(local)) return local;
  return bin; // fall back to PATH
}


// ---------------------------------------------------------------------------
// Global hook installation (env-gated: only app-launched agents report)
// ---------------------------------------------------------------------------

function settingsPath() {
  return path.join(os.homedir(), '.claude', 'settings.json');
}

// hooksInstalled/mergeHooksInto/loadSettings live in ./hooksmerge.js (electron-
// free so the merge — and the corrupt-settings abort path below — can be unit
// tested; see test/hooksmerge.test.js).
async function ensureHooksInstalled() {
  const file = settingsPath();
  // This file is the shared CLI config — NOT owned by this app. loadSettings
  // distinguishes a missing file (first run, fine to create) from a parse/IO
  // failure. On a parse failure we must bail out rather than default settings
  // to {} and write it back, which would wipe the user's permissions / model
  // prefs / other hooks.
  const loaded = hooksMerge.loadSettings(file);
  if (!loaded.ok) {
    const err = loaded.error;
    await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: 'Command Center setup',
      message: 'Could not read ~/.claude/settings.json',
      detail:
        `${err.message}\n\n` +
        'A backup was saved alongside it. Status hooks were NOT installed, to ' +
        'avoid overwriting your existing settings. Fix or restore the file and ' +
        'restart to try again.',
    });
    return;
  }
  const settings = loaded.settings; // genuine first run already normalized to {}

  if (hooksMerge.hooksInstalled(settings, HOOK_EVENTS, REPORT_SCRIPT)) return;

  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    buttons: ['Install', 'Skip'],
    defaultId: 0,
    cancelId: 1,
    title: 'Command Center setup',
    message: 'Install status hooks into ~/.claude/settings.json?',
    detail:
      'Adds lifecycle hooks so worktrees launched from Command Center report their ' +
      'status (busy / needs-input / idle). Hooks are gated on an environment ' +
      'variable, so sessions you open manually are unaffected.',
  });
  if (response !== 0) return;

  // Merge the hooks block in place so every pre-existing key on `settings`
  // (permissions, model prefs, unrelated hooks) is preserved.
  hooksMerge.mergeHooksInto(settings, HOOK_EVENTS, REPORT_SCRIPT);

  writeJsonAtomic(file, settings);
}

// ---------------------------------------------------------------------------
// Bundled skills (/cc-manage, /cc-clean-worktrees) → ~/.claude/skills
// ---------------------------------------------------------------------------

const BUNDLED_SKILLS_DIR = path.join(__dirname, 'skills');
const USER_SKILLS_DIR = path.join(os.homedir(), '.claude', 'skills');

// Missing skills: ask (Install / Skip), again on every start until installed,
// like the hooks. Copies CC installed and the user hasn't edited are updated
// silently when the bundled version changes; edited or unmarked copies are
// left alone (see hooks/skillsync.js).
async function ensureSkillsInstalled() {
  let plan;
  try {
    plan = skillSync.planSync(BUNDLED_SKILLS_DIR, USER_SKILLS_DIR);
  } catch (err) {
    log.warn('skills', 'could not check the bundled skills', err);
    return;
  }
  for (const s of plan.skip) log.info('skills', `left ${s.name} alone: ${s.reason}`);

  if (plan.update.length) {
    const r = skillSync.applySync({ install: [], update: plan.update });
    if (r.written.length) log.info('skills', `updated ${r.written.join(', ')}`);
    for (const e of r.errors) log.error('skills', `could not update ${e.name}: ${e.error}`);
  }
  if (!plan.install.length) return;

  const names = plan.install.map((s) => `/${s.name}`).join(' and ');
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    buttons: ['Install', 'Skip'],
    defaultId: 0,
    cancelId: 1,
    title: 'Command Center setup',
    message: `Install the ${names} skills into ~/.claude/skills?`,
    detail:
      'They let a Claude Code session started from Command Center turn a plan into ' +
      'worktrees with running sessions, and clean up merged or abandoned worktrees. ' +
      'Both ask before they change anything, and they do nothing in sessions you ' +
      'open outside Command Center.',
  });
  if (response !== 0) return;
  const r = skillSync.applySync({ install: plan.install, update: [] });
  if (r.written.length) log.info('skills', `installed ${r.written.join(', ')}`);
  if (r.errors.length) {
    const detail = r.errors.map((e) => `${e.name}: ${e.error}`).join('\n');
    log.error('skills', `could not install: ${detail}`);
    dialog.showErrorBox('Command Center — could not install the skills', detail);
  }
}

// ---------------------------------------------------------------------------
// Local HTTP server — receives hook events, forwards to renderer
// ---------------------------------------------------------------------------

function startServer() {
  return new Promise((resolve) => {
    // Request handling itself lives in ./hookserver.js (electron-free — the
    // agents map, per-agent secret and renderer sink are injected — so it can
    // be integration tested against a real http server; see
    // test/hookserver.test.js). Only the actual http.Server + listen() stay
    // here since serverPort/agents are main.js state.
    const server = http.createServer(
      createRequestHandler({ agents, agentSecret, sendToRenderer, runCommand, log })
    );
    // A connection that opens and never sends (or sends a partial request and
    // stalls) would otherwise hang its socket forever. 5s is generous for a
    // localhost loopback hook payload; setTimeout emits 'timeout' on the
    // socket, whose default handler (none set here) just destroys it.
    server.setTimeout(5000);
    // An unhandled server 'error' event is fatal — same rationale as the
    // per-request 'error' listener inside the handler.
    server.on('error', (err) => log.error('hook-server', 'server error', err));
    server.listen(0, '127.0.0.1', () => {
      serverPort = server.address().port;
      resolve();
    });
  });
}

// ---------------------------------------------------------------------------
// Agent (PTY) management
// ---------------------------------------------------------------------------

function spawnAgent(id, cwd, opts = {}) {
  // Record the cwd as known BEFORE the actual spawn (even a failed spawn's
  // cwd was legitimately requested through the agent lifecycle, not just any
  // renderer-supplied string reaching a git/editor handler directly).
  rememberAgentDir(cwd);
  const shell = resolveClaude();
  // `--resume <id>` reopens a prior Claude session; permission flag (if any)
  // follows so it applies to the resumed run too; a first prompt (only on a
  // fresh session) is the last positional. See spawnargs.js.
  let args;
  try {
    args = buildClaudeArgs({ resume: opts.resume, bypass: opts.bypass, prompt: opts.prompt });
  } catch (err) {
    sendToRenderer('agent:exit', { id, error: errMsg(err) });
    remoteHub.emit('exit', id, { exitCode: null, error: errMsg(err) });
    return;
  }

  // A phone-initiated spawn passes its own size so the first output is drawn
  // at the phone's width instead of 80 cols until the first resize lands.
  const isDim = (v) => Number.isInteger(v) && v >= 2 && v <= 500;
  const sized = isDim(opts.cols) && isDim(opts.rows);
  const cols = sized ? opts.cols : 80;
  const rows = sized ? opts.rows : 30;

  let term;
  try {
    term = pty.spawn(shell, args, {
      name: 'xterm-color',
      cols,
      rows,
      cwd,
      // CC_CLI: the /command CLI the bundled skills call (`node "$CC_CLI" <op>`),
      // next to the hook script so it is unpacked from the asar too.
      env: {
        ...process.env,
        CC_PORT: String(serverPort),
        CC_AGENT_ID: id,
        CC_SECRET: agentSecret(id),
        CC_CLI: CC_CLI_SCRIPT,
      },
    });
  } catch (err) {
    // cwd gone (e.g. a removed worktree) or claude not found — report as an
    // immediate exit so the renderer can surface it rather than hang.
    sendToRenderer('agent:exit', { id, error: errMsg(err) });
    remoteHub.emit('exit', id, { exitCode: null, error: errMsg(err) });
    return;
  }

  const buf = createRingBuffer();
  scrollback.set(id, buf);
  const modes = createModeTracker();
  termModes.set(id, modes);
  // `owner`: which device the size belongs to (a restart passes it on).
  ptySizes.request(id, opts.owner || (sized ? 'remote' : 'desktop'), cols, rows);

  term.onData((data) => {
    sendToRenderer('agent:data', { id, data });
    modes.feed(data);
    remoteHub.emit('data', id, buf.append(data), data);
  });
  term.onExit(({ exitCode } = {}) => {
    // A restart may already have put a new pty under this id.
    if (agents.get(id) !== term) return;
    agents.delete(id);
    scrollback.delete(id);
    termModes.delete(id);
    ptySizes.forget(id);
    // Restarting: the old process ending is not the agent ending.
    if (restarting.delete(id)) return;
    sendToRenderer('agent:exit', { id, exitCode });
    remoteHub.emit('exit', id, { exitCode });
  });

  agents.set(id, term);
}

// Resize through the size tracker: an unchanged size never touches the pty (so
// no needless app redraw), and the renderer is told when ownership flips so the
// desktop knows to reclaim the size on its next activate/keystroke.
// `repaint`: the caller needs a fresh full redraw even if the size is
// unchanged (a phone attaching): nudge the height by one row and back, so the
// app gets SIGWINCH and redraws.
function resizeAgent(id, cols, rows, owner, { repaint = false } = {}) {
  const term = agents.get(id);
  if (!term) return;
  const prevOwner = ptySizes.owner(id);
  try {
    if (ptySizes.request(id, owner, cols, rows)) {
      term.resize(cols, rows);
    } else if (repaint) {
      term.resize(cols, rows > 2 ? rows - 1 : rows + 1);
      term.resize(cols, rows);
    }
  } catch {
    /* ignore resize on dead pty */
  }
  if (owner !== prevOwner) sendToRenderer('agent:sizeOwner', { id, owner });
}

// Restart an agent's pty in place (same id): stop the old process tree, wait
// for it to exit, then spawn `opts` (a --resume at the new size). The old exit
// is not reported to the renderer or the phone. Resolves true once the new pty
// runs. Used when the phone or the desktop takes control of an agent.
const restarting = new Set();

// `claude stop <id>` ends a session left running in the background (its
// conversation is kept). Errors (nothing running) are expected and ignored.
function stopBackgroundSession(sessionId) {
  if (!sessionId) return Promise.resolve();
  return new Promise((resolve) => {
    execFile(resolveClaude(), ['stop', String(sessionId).slice(0, 8)], { timeout: 8000, windowsHide: true }, () =>
      resolve(),
    );
  });
}

function restartAgent(id, cwd, opts) {
  return new Promise((resolve) => {
    const old = agents.get(id);
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      clearTimeout(fallback);
      if (agents.get(id) === old) {
        // The old pty never reported its exit: drop it and its state by hand.
        agents.delete(id);
        restarting.delete(id);
      }
      // The killed claude may have left its session running in the background,
      // and `--resume` then refuses ("running in the background"). Stop it first.
      stopBackgroundSession(opts && opts.resume).then(() => {
        spawnAgent(id, cwd, opts);
        resolve(agents.has(id));
      });
    };
    if (!old) return start();
    restarting.add(id);
    // Grace for the OS to release the old process's handles (cwd lock).
    old.onExit(() => setTimeout(start, 250));
    const fallback = setTimeout(start, 5000);
    killAgent(id);
  });
}

// Kill the agent and its child processes. claude spawns children that keep a
// handle on the worktree cwd; on Windows only a tree kill releases the lock.
function killAgent(id) {
  const term = agents.get(id);
  if (!term) return;
  const killPty = () => {
    try {
      term.kill();
    } catch {
      /* already exiting */
    }
  };
  if (process.platform === 'win32') {
    // taskkill /T walks the tree from the root pid, so the pty must stay alive
    // until it finishes — killing it first orphans the children, which keep
    // the worktree locked. The pty exit (and so killAndWait) then follows the
    // tree kill instead of racing it.
    execFile('taskkill', ['/F', '/T', '/PID', String(term.pid)], (err) => {
      if (err) log.warn('pty', `taskkill failed for agent ${id} (pid ${term.pid})`, err);
      killPty();
    });
    return;
  }
  killPty();
}

// Force-remove a directory, retrying briefly while handles are released.
// Returns true once the directory is gone, false if it still exists after all
// retries (e.g. a process is still holding a lock) so callers can report the
// incomplete cleanup instead of assuming success.
async function rmDirRetry(target) {
  for (let i = 0; i < 5; i++) {
    try {
      await fs.promises.rm(target, { recursive: true, force: true });
    } catch {
      /* locked; retry */
    }
    if (!fs.existsSync(target)) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return !fs.existsSync(target);
}

// ---------------------------------------------------------------------------
// Git change watchers — push a 'git:changed' to the renderer when a watched
// repo's .git changes (branch switch, commit, staging), so the sidebar updates
// promptly instead of only on the next poll. Best-effort and purely additive:
// the renderer keeps a foreground poll as the correctness floor, so a missed or
// unsupported fs.watch event just falls back to the slower refresh.
// ---------------------------------------------------------------------------

const gitWatchers = new Map(); // dir -> FSWatcher
let gitChangeTimer = null;
// Dirs that fired since the last flush. `null` means "unknown/mixed" — a caller
// passed no dir, or more than one distinct dir changed inside the same debounce
// window — so the renderer should fall back to a full refresh instead of
// guessing which one to scope to.
let pendingGitDirs = new Set();
let pendingGitDirsUnknown = false;

function scheduleGitChanged(dir) {
  // git touches several files per operation; coalesce into one notification.
  if (dir) pendingGitDirs.add(dir);
  else pendingGitDirsUnknown = true;
  clearTimeout(gitChangeTimer);
  gitChangeTimer = setTimeout(() => {
    const changedDir =
      !pendingGitDirsUnknown && pendingGitDirs.size === 1 ? [...pendingGitDirs][0] : null;
    pendingGitDirs = new Set();
    pendingGitDirsUnknown = false;
    sendToRenderer('git:changed', { dir: changedDir });
  }, 400);
}

function watchGitDirs(dirs) {
  const wanted = new Set(Array.isArray(dirs) ? dirs : []);
  for (const [dir, w] of gitWatchers) {
    if (wanted.has(dir)) continue;
    try {
      w.close();
    } catch {
      /* already closed */
    }
    gitWatchers.delete(dir);
  }
  for (const dir of wanted) {
    if (gitWatchers.has(dir)) continue;
    try {
      const w = fs.watch(path.join(dir, '.git'), { persistent: false }, () => scheduleGitChanged(dir));
      w.on('error', () => {
        try {
          w.close();
        } catch {
          /* noop */
        }
        gitWatchers.delete(dir);
      });
      gitWatchers.set(dir, w);
    } catch {
      // No .git, or fs.watch unsupported for this path — the poll floor covers it.
    }
  }
}

// ---------------------------------------------------------------------------
// Workflow feature watcher — pushes 'workflow:changed { dirs }' when a watched
// folder's `.workflow/` changes (see featurewatch.js). Fed by the same
// 'watch:set' list as the git watchers, so non-git workspaces are covered.
// ---------------------------------------------------------------------------

const featureWatcher = createFeatureWatcher({
  onChange: (dirs) => sendToRenderer('workflow:changed', { dirs }),
});

// Guard for the workflow:* handlers. `cwd` is accepted when it is a known dir,
// or when git lists it as a linked worktree of the known project `dir` (a
// sleeping worktree row is not "known" after a restart, same as worktree:remove).
// Only positive results are cached, per `dir|cwd`.
const workflowCwdOk = new Set();
async function workflowCwdAllowed(dir, cwd) {
  if (typeof cwd !== 'string' || !cwd) return false;
  if (isKnownDir(cwd)) return true;
  if (typeof dir !== 'string' || !dir || !isKnownDir(dir)) return false;
  const key = `${dir}|${cwd}`;
  if (workflowCwdOk.has(key)) return true;
  if (!(await worktreeCheck.isRegisteredWorktreeOf(dir, cwd))) return false;
  workflowCwdOk.add(key);
  return true;
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

// Register a folder as a project (desktop picker or phone). Idempotent.
function addProjectDir(dir) {
  const projects = loadProjects();
  if (!projects.some((p) => normPath(p.dir) === normPath(dir))) {
    invalidateProjectType(dir); // re-scan a (possibly re-added) dir fresh
    projects.push({ dir, name: path.basename(dir) });
    saveProjects(projects);
  }
  return projects;
}

// Register a workspace. `useParent` uses `parent` as-is (an existing folder
// becomes the workspace); otherwise `name` is created as a subfolder
// `parent/name`. Returns the enriched record, or { canceled } / { error }.
function createWorkspace({ parent, name, useParent } = {}) {
  if (!parent) return { canceled: true };
  name = (typeof name === 'string' ? name : '').trim() || path.basename(parent);
  let dir;
  if (useParent) {
    dir = parent;
  } else {
    // name becomes a path segment here, so reject shell metacharacters that
    // could leak through when the dir is later used as a cwd.
    if (hasShellMeta(name)) {
      return { error: 'Workspace name contains unsafe characters (& | ; < > ( ) ! ^ % $ " \' `).' };
    }
    dir = path.join(parent, name.replace(/[/\\]/g, '-'));
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (err) {
      return { error: errMsg(err).trim() };
    }
  }
  const list = loadWorkspaces();
  if (!list.some((w) => normPath(w.dir) === normPath(dir))) {
    invalidateProjectType(dir); // fresh dir — drop any stale cached type
    list.push({ dir, name });
    saveWorkspaces(list);
  }
  return enrich({ dir, name });
}

function registerIpc() {
  ipcMain.on('watch:set', (_e, dirs) => {
    watchGitDirs(dirs);
    featureWatcher.set(dirs);
  });

  // Workflow phase at a glance. Each takes { dir, cwd, ... }; a refused request
  // (unknown cwd, invalid slug or since) resolves to null.
  ipcMain.handle('workflow:features', async (_e, a) => {
    const { dir, cwd } = a || {};
    return (await workflowCwdAllowed(dir, cwd)) ? workflowPhase.listFeatures(cwd) : null;
  });
  ipcMain.handle('workflow:phase', async (_e, a) => {
    const { dir, cwd, slug } = a || {};
    if (!workflowPhase.isValidSlug(slug)) return null;
    return (await workflowCwdAllowed(dir, cwd)) ? workflowPhase.featureState(cwd, slug) : null;
  });
  ipcMain.handle('workflow:pin', async (_e, a) => {
    const { dir, cwd, since } = a || {};
    if (typeof since !== 'number' || !Number.isFinite(since)) return null;
    return (await workflowCwdAllowed(dir, cwd)) ? workflowPhase.firstFeatureSince(cwd, since) : null;
  });

  // Renderer-forwarded log lines land in the same file as main-process logs.
  const rendererLog = log.make('renderer');
  ipcMain.on('log', (_e, { level, args }) => {
    const fn = rendererLog[level] || rendererLog.info;
    fn(...(Array.isArray(args) ? args : [args]));
  });

  ipcMain.handle('projects:list', () => loadProjects().map(enrich));

  // Persist a new project order (array of dirs from the sidebar drag-reorder).
  // Any project missing from the list is appended, so a stale list never drops
  // a project.
  ipcMain.handle('projects:reorder', (_e, dirs) => {
    const projects = loadProjects();
    const byDir = new Map(projects.map((p) => [p.dir, p]));
    const ordered = dirs.map((d) => byDir.get(d)).filter(Boolean);
    for (const p of projects) if (!dirs.includes(p.dir)) ordered.push(p);
    saveProjects(ordered);
    return ordered.map(enrich);
  });

  ipcMain.handle('projects:add', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory'],
    });
    if (canceled || !filePaths[0]) return loadProjects().map(enrich);
    // Return enriched (isGit/type) so the sidebar keeps its icons immediately,
    // rather than dropping them until the next 15s poll — parity with
    // projects:list / :reorder / the workspace handlers.
    return addProjectDir(filePaths[0]).map(enrich);
  });

  ipcMain.handle('projects:remove', (_e, dir) => {
    const projects = loadProjects().filter((p) => p.dir !== dir);
    invalidateProjectType(dir);
    saveProjects(projects);
    return projects.map(enrich);
  });

  // -- Workspaces: scratch folders, no git required --------------------------

  ipcMain.handle('workspaces:list', () => loadWorkspaces().map(enrich));

  // Step 1 of workspace creation: pick a folder. Existing folders are fine
  // (the renderer's next step decides whether to use it as-is or nest under
  // it), and the picker's own "New folder" button covers creating one.
  ipcMain.handle('workspaces:pickFolder', async () => {
    // Start at the Workspaces folder when it is set and exists; otherwise the
    // dialog behaves as before (Windows reopens the last folder).
    const wsRoot = usableRoot(loadPathRoots().workspaceRoot);
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
      title: 'Choose a folder for the workspace',
      ...(wsRoot ? { defaultPath: wsRoot } : {}),
    });
    if (canceled || !filePaths[0]) return { canceled: true };
    return { path: filePaths[0] };
  });

  // Step 2: register the workspace. `useParent` uses the picked folder as-is
  // (an existing folder becomes the workspace); otherwise `name` is created as
  // a subfolder `parent/name`. Returns the enriched record, or { canceled }/
  // { error }.
  ipcMain.handle('workspaces:create', (_e, opts = {}) => createWorkspace(opts));


  // `deleteFolder` also wipes the folder from disk. Only a registered workspace
  // dir is ever deleted (never an arbitrary renderer-supplied path), and never a
  // drive root or the home dir — `useParent` lets either be registered as-is.
  // The workspace is forgotten even if deletion fails; `error` reports it.
  ipcMain.handle('workspaces:remove', async (_e, dir, { deleteFolder } = {}) => {
    const all = loadWorkspaces();
    let error;
    if (deleteFolder && all.some((w) => w.dir === dir)) {
      const resolved = path.resolve(dir);
      if (resolved === path.parse(resolved).root || normPath(resolved) === normPath(os.homedir())) {
        error = `Refusing to delete ${resolved}.`;
      } else {
        // A live recursive watch on <dir>/.workflow blocks deleting the folder on Windows.
        featureWatcher.close(resolved);
        if (!(await rmDirRetry(resolved))) {
          error = `Could not fully delete ${resolved} — a file may still be in use.`;
        }
      }
    }
    const list = all.filter((w) => w.dir !== dir);
    invalidateProjectType(dir);
    saveWorkspaces(list);
    return { workspaces: list.map(enrich), error };
  });

  ipcMain.handle('workspaces:reorder', (_e, dirs) => {
    const list = loadWorkspaces();
    const byDir = new Map(list.map((w) => [w.dir, w]));
    const ordered = dirs.map((d) => byDir.get(d)).filter(Boolean);
    for (const w of list) if (!dirs.includes(w.dir)) ordered.push(w);
    saveWorkspaces(ordered);
    return ordered.map(enrich);
  });

  ipcMain.handle('projects:worktrees', (_e, dir) => (isKnownDir(dir) ? listWorktrees(dir) : []));

  // Local + remote branches, each flagged for whether it already has a worktree
  // (local) or a matching local branch (remote). Plus the repo's current branch.
  ipcMain.handle('branches:list', async (_e, dir) => {
    if (!isKnownDir(dir)) return { current: null, local: [], remote: [] };
    const [local, remote, worktrees] = await Promise.all([
      listBranches(dir),
      listRemoteBranches(dir),
      listWorktrees(dir),
    ]);
    const taken = new Set(worktrees.map((w) => w.branch).filter(Boolean));
    const localSet = new Set(local);
    return {
      current: gitBranch(dir),
      local: local.map((name) => ({ name, hasWorktree: taken.has(name) })),
      remote: remote.map((name) => ({
        name,
        hasLocal: localSet.has(name.split('/').slice(1).join('/')),
      })),
    };
  });

  // Create a worktree. `mode` selects the source:
  //   new    -> create branch `branch`, optionally forked from `base`
  //   local  -> check out an existing local branch
  //   remote -> create a local tracking branch from a remote ref (origin/x -> x)
  ipcMain.handle('worktree:create', async (_e, { dir, mode, branch, base }) => {
    if (!isKnownDir(dir)) return { error: 'Unknown project directory.' };
    // Open at <wt-root>/<repo>, creating it if needed: Electron's defaultPath
    // must be an existing folder, or Windows treats its last part as a file
    // name. No root, or mkdir fails → no defaultPath (behaves as before).
    let pickerDir = null;
    const wtRoot = usableRoot(loadPathRoots().worktreeRoot);
    if (wtRoot) {
      const want = ccPaths.worktreePickerDir(wtRoot, dir);
      try {
        fs.mkdirSync(want, { recursive: true });
        pickerDir = want;
      } catch (err) {
        log.warn('paths', `could not create ${want}`, err);
      }
    }
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
      title: `Choose parent folder for worktree "${branch}"`,
      ...(pickerDir ? { defaultPath: pickerDir } : {}),
    });
    if (canceled || !filePaths[0]) return { canceled: true };
    if (hasShellMeta(branch)) {
      return { error: 'Branch name contains unsafe characters (& | ; < > ( ) ! ^ % $ " \' `).' };
    }
    // A ref/branch name starting with '-' is indistinguishable from a git
    // option once it hits argv — reject it up front rather than relying on
    // the `--` separator below alone (see hasLeadingDash in jsonstore.js for
    // why `--` isn't sufficient on its own for `-b <name>`).
    if (hasLeadingDash(branch) || hasLeadingDash(base)) {
      return { error: 'Branch name cannot start with "-".' };
    }

    let display = branch;
    let args;
    let target;
    if (mode === 'remote') {
      const localName = branch.split('/').slice(1).join('/') || branch;
      if (hasLeadingDash(localName)) {
        return { error: 'Branch name cannot start with "-".' };
      }
      target = path.join(filePaths[0], localName.replace(/[/\\]/g, '-'));
      // `--` ends option parsing before the positional path/commit-ish args.
      args = ['-b', localName, '--', target, branch]; // tracks the remote ref
      display = localName;
    } else if (mode === 'new') {
      target = path.join(filePaths[0], branch.replace(/[/\\]/g, '-'));
      args = ['-b', branch, '--', target, ...(base ? [base] : [])];
    } else {
      target = path.join(filePaths[0], branch.replace(/[/\\]/g, '-'));
      args = ['--', target, branch];
    }
    try {
      const r = await execGit(dir, ['worktree', 'add', ...args]);
      if (!r.ok) throw new Error(r.stderr || r.error.message);
    } catch (err) {
      return { error: errMsg(err).trim() };
    }
    return { path: target, branch: display };
  });

  ipcMain.handle('worktree:remove', async (_e, { dir, path: wtPath, force }) => {
    if (!isKnownDir(dir)) return { error: 'Unknown directory.' };
    // knownAgentDirs only learns a folder when an agent spawns there, so the
    // worktree of a session left sleeping from an earlier app run is not
    // "known" yet. A linked worktree that git lists for the known project is
    // just as legitimate.
    if (!isKnownDir(wtPath) && !(await worktreeCheck.isRegisteredWorktreeOf(dir, wtPath))) {
      return { error: 'Unknown directory.' };
    }
    // A live recursive watch on <wt>/.workflow blocks removing the folder on Windows.
    featureWatcher.close(wtPath);
    const args = ['worktree', 'remove'];
    if (force) args.push('--force');
    args.push('--', wtPath);
    const r = await execGit(dir, args);
    // git unregisters the worktree even when deleting its folder fails
    // ("failed to delete ...: Permission denied"), so a non-zero exit doesn't
    // mean the worktree survived. Only a still-registered worktree is a real
    // refusal; otherwise fall through and clean up the leftover folder.
    if (!r.ok && (await isWorktreeRegistered(dir, wtPath))) {
      return { error: (r.stderr || errMsg(r.error)).trim() };
    }
    // git can unregister the worktree yet leave the directory behind if a file
    // was still locked. Force-clean the leftovers and prune the admin entry.
    const cleaned = await rmDirRetry(wtPath);
    await execGit(dir, ['worktree', 'prune']);
    // git removed the worktree registration, but if the folder itself couldn't
    // be deleted, don't claim success — surface it so the renderer can tell the
    // user the on-disk cleanup was incomplete rather than silently leaving an
    // orphan directory behind.
    if (!cleaned) {
      return {
        ok: false,
        cleanupIncomplete: true,
        error:
          'The worktree was unregistered, but its folder could not be fully ' +
          `deleted (a file may still be locked). Remove it manually:\n\n${wtPath}`,
      };
    }
    return { ok: true };
  });

  ipcMain.handle('agent:spawn', (_e, { id, cwd, opts }) => {
    spawnAgent(id, cwd, opts);
  });

  ipcMain.handle('agent:restart', (_e, { id, cwd, opts }) => restartAgent(id, cwd, opts));

  ipcMain.on('agent:input', (_e, { id, data }) => {
    try {
      agents.get(id)?.write(data);
    } catch {
      /* ignore input to a dead pty (write can throw in the keystroke/onExit race) */
    }
  });

  ipcMain.on('agent:resize', (_e, { id, cols, rows }) => {
    if (Number.isInteger(cols) && Number.isInteger(rows) && cols > 0 && rows > 0) {
      resizeAgent(id, cols, rows, 'desktop');
    }
  });

  ipcMain.on('agent:kill', (_e, { id }) => killAgent(id));

  ipcMain.handle('git:fetch', (_e, cwd) => gitFetch(cwd));
  ipcMain.handle('git:pull', (_e, cwd) => gitPull(cwd));
  // Delete a local branch (used after its worktree is removed). Try the safe
  // `-d` first — git refuses if the branch has commits not merged into its
  // upstream/HEAD, which `-D` would orphan. Only on that refusal do we surface a
  // clear warning and, if the user confirms, escalate to the destructive `-D`.
  // `noPrompt` (phone): never show the force-delete dialog on the PC, where
  // nobody may be watching; an unmerged branch is just kept and reported.
  ipcMain.handle('git:delete-branch', async (_e, { dir, branch, noPrompt }) => {
    if (!isKnownDir(dir)) return { ok: false, error: 'Unknown directory.' };
    // `--` ends option parsing before the positional branch name; a leading
    // '-' in `branch` is rejected up front too (belt-and-braces, see
    // hasLeadingDash in jsonstore.js).
    if (hasLeadingDash(branch)) return { ok: false, error: 'Branch name cannot start with "-".' };
    const safe = await runGit(dir, ['branch', '-d', '--', branch]);
    if (safe.ok) return safe;
    // Anything other than the "not fully merged" refusal is a real failure the
    // user should see as-is (branch missing, still checked out elsewhere, …).
    if (!/not fully merged/i.test(safe.error || '')) return safe;
    if (noPrompt) return { ok: false, error: `Branch "${branch}" has unmerged commits, so it was kept.` };

    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['Force delete', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'Branch not fully merged',
      message: `Branch "${branch}" has commits that are not merged.`,
      detail:
        `${safe.error}\n\n` +
        'Force-deleting permanently discards any commits on this branch that ' +
        "aren't merged or pushed elsewhere. This cannot be undone.",
    });
    if (response !== 0) return { ok: false, cancelled: true, error: 'Branch deletion cancelled.' };
    return runGit(dir, ['branch', '-D', '--', branch]);
  });

  // Current branch for a worktree (reads .git/HEAD). Lets the sidebar refresh a
  // stale label after the user switches branch inside the worktree's terminal.
  ipcMain.handle('git:branch', (_e, cwd) => (isKnownDir(cwd) ? gitBranch(cwd) : null));

  // Clipboard bridge. The preload runs sandboxed, where `require('electron')`
  // does NOT expose the `clipboard` module (only ipcRenderer/contextBridge/etc),
  // so the renderer can't touch the clipboard directly — it has to hop to main.
  // Read is synchronous (sendSync) to keep the renderer's `readClipboard(): string`
  // contract; write is fire-and-forget.
  ipcMain.on('clipboard:read', (e) => {
    e.returnValue = clipboard.readText();
  });
  ipcMain.on('clipboard:write', (_e, text) => {
    if (typeof text === 'string') clipboard.writeText(text);
  });

  // Open a terminal link in the user's default browser. Only http(s) — never
  // hand arbitrary schemes (file:, javascript:) to the OS shell.
  ipcMain.handle('open-external', (_e, url) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });

  // Open a worktree in Visual Studio. Prefers a top-level .sln; otherwise opens
  // the folder ("Open Folder" mode). Returns an error string the UI can surface.
  ipcMain.handle('vs:open', (_e, cwd) =>
    isKnownDir(cwd) ? openInVisualStudio(cwd) : { error: 'Unknown directory.' }
  );

  // Open a worktree in VS Code via the `code` CLI (on PATH after install).
  ipcMain.handle('code:open', (_e, cwd) =>
    isKnownDir(cwd) ? openInVSCode(cwd) : { error: 'Unknown directory.' }
  );

  // Reveal a worktree in the OS file manager (Explorer / Finder / Files).
  ipcMain.handle('explorer:open', async (_e, cwd) => {
    if (!isKnownDir(cwd)) return { error: 'Unknown directory.' };
    const err = await shell.openPath(cwd); // returns '' on success
    return err ? { error: err } : { ok: true };
  });

  ipcMain.handle('git:diffstat', (_e, cwd) => gitDiffStat(cwd));
  ipcMain.handle('git:diff', (_e, { cwd, mode }) => gitDiff(cwd, mode));
  // Docs panel. Every handler gates on isKnownDir(cwd); `dir` (the agent's
  // project root) only selects which record's docs config applies and is never
  // touched on disk. All paths go through docs.resolveDoc before any fs access.
  ipcMain.handle('docs:list', async (_e, { cwd, dir } = {}) => {
    if (!isKnownDir(cwd)) return { folders: [], exts: [], docs: [] };
    const cfg = docConfigForDir(dir);
    return { folders: cfg.folders, exts: cfg.exts, docs: await docs.listDocs(cwd, cfg) };
  });
  ipcMain.handle('docs:read', (_e, { cwd, dir, rel } = {}) =>
    isKnownDir(cwd) ? docs.readDoc(cwd, docConfigForDir(dir), rel) : { ok: false, error: 'Unknown folder' }
  );
  ipcMain.handle('docs:config-set', (_e, { dir, folders, exts } = {}) => {
    const nf = docs.normalizeFolders(folders);
    if (!nf.ok) return nf;
    const ne = docs.normalizeExts(exts);
    if (!ne.ok) return ne;
    const cfg = { folders: nf.folders, exts: ne.exts };
    // The config lives on the project or workspace record, so forgetting the
    // project (projects:remove / workspaces:remove) drops it with the record.
    const stores = [
      [loadProjects, saveProjects],
      [loadWorkspaces, saveWorkspaces],
    ];
    try {
      for (const [load, save] of stores) {
        const r = docs.withDocConfig(load(), dir, cfg);
        if (r.ok) {
          save(r.records);
          return { ok: true, ...cfg };
        }
      }
    } catch (err) {
      return { ok: false, error: errMsg(err) }; // corrupt store or failed write, already surfaced
    }
    return { ok: false, error: 'Unknown project' };
  });
  ipcMain.handle('docs:pick-folder', async (_e, cwd) => {
    if (!isKnownDir(cwd)) return { error: 'Unknown folder' };
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose a docs folder',
      defaultPath: cwd,
      properties: ['openDirectory'],
    });
    if (canceled || !filePaths[0]) return { canceled: true };
    const rel = path.relative(cwd, filePaths[0]);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return { error: 'Pick a folder inside this project.' };
    return { rel: rel.split(path.sep).join('/') || '.' };
  });
  ipcMain.handle('docs:action', async (_e, { cwd, dir, rel, action } = {}) => {
    if (!isKnownDir(cwd)) return { ok: false, error: 'Unknown folder' };
    const res = await docs.docAction(cwd, docConfigForDir(dir), rel, action, DOC_OS_OPS);
    const line = `${action} ${typeof rel === 'string' ? rel : '?'}`; // rel only: no absolute paths in logs
    if (res.ok) log.info('docs', line);
    // fs errors quote absolute paths ("rename 'C:\...'"): keep them out of the log
    else log.warn('docs', `${line} failed: ${String(res.error).replace(/'[^']*'/g, "'…'")}`);
    return res;
  });

  registerRemoteIpc();
}

// Docs config ({ folders, exts }) for the project or workspace record at
// `dir`, defaults when it has none. A corrupt stored value is ignored (and
// logged), never trusted.
function docConfigForDir(dir) {
  try {
    const { folders, exts, invalid } = docs.docConfigFor([...loadProjects(), ...loadWorkspaces()], dir);
    if (invalid) log.warn('docs', 'ignoring invalid docFolders/docExts, using the defaults');
    return { folders, exts };
  } catch {
    // corrupt store: already surfaced by warnCorruptOnce
    return { folders: [...docs.DEFAULT_FOLDERS], exts: [...docs.DEFAULT_EXTS] };
  }
}

// OS calls for docs.docAction: Recycle Bin, Explorer, the injection-safe
// VS Code launcher from editors.js, and the OS handler for .html files (the
// browser, normally). openPath takes a native path (no URL parsing) and
// resolves with an error string instead of rejecting.
const DOC_OS_OPS = {
  trashItem: (file) => shell.trashItem(file),
  showItemInFolder: (file) => shell.showItemInFolder(file),
  openInEditor: (file) => openInVSCode(file),
  openInBrowser: async (file) => {
    const err = await shell.openPath(file);
    if (err) throw new Error(err);
  },
  get tempDir() {
    return path.join(app.getPath('temp'), 'command-center-docs');
  },
};

// ---------------------------------------------------------------------------
// Shared handlers — used by both the desktop IPC above and the remote rpc table
// below, so the phone gets exactly the same guards and result shapes.
// ---------------------------------------------------------------------------

const enrich = (p) => ({ ...p, isGit: isGitRepo(p.dir), type: detectProjectTypeCached(p.dir) });

// Git fetch / pull for the active worktree. pull is --ff-only so a button
// press can never spawn a merge commit or drop the user into a conflict.
function gitFetch(cwd) {
  return isKnownDir(cwd) ? runGit(cwd, ['fetch', '--prune']) : { ok: false, error: 'Unknown directory.' };
}

function gitPull(cwd) {
  return isKnownDir(cwd) ? runGit(cwd, ['pull', '--ff-only']) : { ok: false, error: 'Unknown directory.' };
}

// Added + removed line counts for a worktree vs HEAD (staged + unstaged),
// shown as a "+N/-M" badge in the sidebar.
async function gitDiffStat(cwd) {
  if (!isKnownDir(cwd)) return { added: 0, removed: 0 };
  const { ok, stdout } = await execGit(cwd, ['diff', '--numstat', 'HEAD']);
  if (!ok) return { added: 0, removed: 0 };
  let added = 0;
  let removed = 0;
  for (const line of stdout.split(/\r?\n/)) {
    const m = line.match(/^(\d+|-)\t(\d+|-)\t/);
    if (m) {
      if (m[1] !== '-') added += +m[1];
      if (m[2] !== '-') removed += +m[2];
    }
  }
  return { added, removed };
}

// Full unified diff for the diff viewer. `mode`:
//   wip    -> uncommitted working tree vs HEAD (staged + unstaged)
//   branch -> this branch vs its base (origin/main …), i.e. the PR-style diff
// Returns { ok, diff, base? } or { ok:false, error }. maxBuffer is bumped so a
// large diff isn't truncated into a spawn error.
async function gitDiff(cwd, mode) {
  if (!isKnownDir(cwd)) return { ok: false, error: 'Unknown directory.' };
  if (mode === 'branch') {
    const base = await resolveDiffBase(cwd);
    if (!base) return { ok: false, error: 'No base branch (origin/main, main, master…) found.' };
    const r = await execGit(cwd, ['diff', `${base}...HEAD`]);
    if (!r.ok) return { ok: false, error: r.stderr.trim() || String(r.error.message) };
    return { ok: true, diff: r.stdout, base };
  }

  const r = await execGit(cwd, ['diff', 'HEAD']);
  if (!r.ok) return { ok: false, error: r.stderr.trim() || String(r.error.message) };
  return { ok: true, diff: r.stdout };
}

// ---------------------------------------------------------------------------
// Remote access (phone app) — opt-in WSS server. Protocol, auth, cert and the
// server itself live in electron-free modules (remoteproto/remoteauth/
// remotecert/remoteserver.js); this section is the main-process glue.
//
// The renderer stays the source of truth for agents: it pushes snapshots here
// ('remote:agents') and executes spawn/resume/kill on request
// ('remote:command'), so the desktop sidebar and the phone never disagree.
// ---------------------------------------------------------------------------

const REMOTE_FILE = path.join(app.getPath('userData'), 'remote.json');
const REMOTE_CERT_DIR = path.join(app.getPath('userData'), 'remote');
const REMOTE_DEFAULTS = { enabled: false, port: 47820, bindHost: '0.0.0.0', advertisedHost: '', tokenEnc: '', pushToken: '' };
const RENDERER_COMMAND_TIMEOUT_MS = 5000;
// Close codes the phone treats as terminal (no auto-reconnect).
const CLOSE_REVOKED = 4001; // token/cert regenerated: re-pair needed
const CLOSE_KICKED = 4003; // "Disconnect all" from the desktop

const remote = {
  server: null,
  status: 'off', // off | starting | listening | error
  error: null,
  fingerprint: null,
  lockout: remoteAuth.createLockout(), // in-memory: an app restart resets it
};
// Snapshot forwarded to phones. `seq` is main's own counter (monotonic across
// renderer reloads); `rendererSeq` drops out-of-order pushes within one
// renderer lifetime.
let remoteAgents = { seq: 0, desktopUi: false, list: [] };
let rendererSeq = 0;
const pendingCommands = new Map(); // reqId -> { resolve, reject, timer }
let commandSeq = 0;

function loadRemoteConfig() {
  try {
    return { ...REMOTE_DEFAULTS, ...readJsonSafe(REMOTE_FILE, {}) };
  } catch (err) {
    // Corrupt file (already backed up by readJsonSafe): fall back to defaults,
    // i.e. remote access off. Never block startup on it.
    log.warn('remote', 'remote.json unreadable — remote access disabled', err);
    return { ...REMOTE_DEFAULTS };
  }
}

function saveRemoteConfig(cfg) {
  writeJsonAtomic(REMOTE_FILE, cfg);
}

// The pairing token, encrypted at rest with the OS keystore (DPAPI on
// Windows). Created on first use. Never logged.
function remoteToken(cfg) {
  if (cfg.tokenEnc) {
    try {
      return safeStorage.decryptString(Buffer.from(cfg.tokenEnc, 'base64'));
    } catch (err) {
      log.warn('remote', 'stored remote token could not be decrypted — generating a new one', err);
    }
  }
  return rotateRemoteToken(cfg);
}

function rotateRemoteToken(cfg) {
  const token = remoteAuth.generateToken();
  cfg.tokenEnc = safeStorage.encryptString(token).toString('base64');
  saveRemoteConfig(cfg);
  return token;
}

// ---- background alerts (Firebase Cloud Messaging) --------------------------
// The phone has no always-on connection: it registers an FCM token when it
// connects, and the PC pushes needs-input / finished alerts to it.

const pushNotifier = createPushNotifier();
let fcmClient; // undefined = not loaded yet, null = no usable key
let pushError = null;

// The send-only service account key that signs the pushes. Release builds
// bundle it (release.yml, from a repo secret); for a dev run, drop it in
// bundled/fcm-key.json (git-ignored). It can only send messages, so shipping
// it in a public installer is acceptable.
const BUNDLED_FCM_KEY = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'bundled', 'fcm-key.json');

function getFcm() {
  if (fcmClient !== undefined) return fcmClient;
  fcmClient = null;
  if (!fs.existsSync(BUNDLED_FCM_KEY)) return fcmClient;
  try {
    fcmClient = createFcmClient(parseServiceAccount(fs.readFileSync(BUNDLED_FCM_KEY, 'utf8')));
  } catch (err) {
    log.warn('remote', 'bundled Firebase key could not be used', err);
  }
  return fcmClient;
}

// Resolves 'ok' | 'skipped' (no key or no phone registered yet) | 'error'.
async function sendPush(data) {
  const cfg = loadRemoteConfig();
  const fcm = getFcm();
  if (!fcm || !cfg.pushToken) return 'skipped';
  try {
    const result = await fcm.send(cfg.pushToken, data);
    if (result === 'invalid-token') {
      saveRemoteConfig({ ...loadRemoteConfig(), pushToken: '' }); // the phone registers again on its next connect
      return 'skipped';
    }
    pushError = null;
    return 'ok';
  } catch (err) {
    pushError = errMsg(err);
    log.warn('remote', 'push failed', err);
    return 'error';
  }
}

function pushForAgents(snapshot) {
  if (!snapshot.desktopUi || !remote.server) return;
  const { notify, dismiss } = pushNotifier.apply(snapshot.list);
  for (const n of notify) sendPush({ type: n.kind, agentId: n.id, label: n.label });
  for (const d of dismiss) sendPush({ type: 'dismiss', kind: d.kind, agentId: d.id });
}

// Candidate addresses for the pairing QR: non-internal IPv4, Tailscale's
// CGNAT range (100.64.0.0/10) first since it is stable and private.
function remoteHostOptions() {
  const out = [];
  for (const [iface, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.internal || a.family !== 'IPv4') continue;
      const [o1, o2] = a.address.split('.').map(Number);
      out.push({ address: a.address, iface, tailscale: o1 === 100 && o2 >= 64 && o2 <= 127 });
    }
  }
  return out.sort((x, y) => Number(y.tailscale) - Number(x.tailscale));
}

function effectiveAdvertisedHost(cfg) {
  return cfg.advertisedHost || remoteHostOptions()[0]?.address || '127.0.0.1';
}

// Decrypted token while the server runs (read per upgrade attempt, so a
// Regenerate applies to the very next connection).
let activeRemoteToken = null;

async function startRemote() {
  await stopRemote();
  const cfg = loadRemoteConfig();
  if (!cfg.enabled) return;
  if (!safeStorage.isEncryptionAvailable()) {
    remote.status = 'error';
    remote.error = 'OS encryption is unavailable, so the pairing token cannot be stored safely.';
    return;
  }
  remote.status = 'starting';
  remote.error = null;
  try {
    activeRemoteToken = remoteToken(cfg);
    const pems = await loadOrCreateCert(REMOTE_CERT_DIR, { hosts: [effectiveAdvertisedHost(cfg)] });
    remote.fingerprint = pems.fingerprint;
    const server = createRemoteServer({
      cert: pems.cert,
      key: pems.key,
      getToken: () => activeRemoteToken,
      lockout: remote.lockout,
      log,
      createHandler: ({ send, close }) =>
        createConnectionHandler({
          send,
          close,
          hub: remoteHub,
          hasPty: (id) => agents.has(id),
          getBuffer: (id) => scrollback.get(id) || null,
          writeInput: (id, data) => {
            try {
              agents.get(id)?.write(data);
            } catch {
              /* pty exiting */
            }
          },
          resize: resizeAgent,
          sizeOwner: (id) => ptySizes.owner(id),
          // The phone opens a terminal the desktop controls: the renderer
          // restarts the session at the phone's size (false = no session).
          takeover: (id, cols, rows) =>
            rendererCommand('takeover', { id, owner: 'remote', cols, rows }, { timeoutMs: 20000 }).then(
              (r) => !!(r && r.restarted),
            ),
          modePrefix: (id) => termModes.get(id)?.prefix() ?? '',
          getAgents: () => remoteAgents,
          registerPush: (token) => {
            const cfg = loadRemoteConfig();
            if (cfg.pushToken !== token) saveRemoteConfig({ ...cfg, pushToken: token });
          },
          rpc: remoteRpc,
          log,
        }),
    });
    await server.listen(cfg.port, cfg.bindHost);
    remote.server = server;
    remote.status = 'listening';
    log.info('remote', `remote access listening on ${cfg.bindHost}:${cfg.port}`);
  } catch (err) {
    remote.status = 'error';
    remote.error =
      err && err.code === 'EADDRINUSE'
        ? `Port ${cfg.port} is already in use.`
        : err && err.code === 'EADDRNOTAVAIL'
          ? `${cfg.bindHost} is not an address of this PC.`
          : errMsg(err);
    log.error('remote', 'could not start remote access', err);
  }
}

async function stopRemote() {
  const server = remote.server;
  remote.server = null;
  remote.status = 'off';
  activeRemoteToken = null;
  if (server) await server.close();
}

// Mark the desktop UI as gone (reload / crash) so phones show a banner instead
// of a stale list; the next renderer push restores it.
function markDesktopUiGone() {
  rendererSeq = 0;
  publishAgents({ desktopUi: false, list: remoteAgents.list });
  for (const [reqId, p] of pendingCommands) {
    clearTimeout(p.timer);
    p.reject(new Error('Desktop window reloaded.'));
    pendingCommands.delete(reqId);
  }
}

function publishAgents({ desktopUi, list }) {
  remoteAgents = { seq: remoteAgents.seq + 1, desktopUi, list };
  remoteHub.emit('agents', remoteAgents);
  pushForAgents(remoteAgents);
}

// Only the fields the phone needs, coerced to the documented types — the
// renderer is trusted, but a malformed entry must not reach the wire.
function sanitizeAgent(a) {
  const str = (v) => (typeof v === 'string' ? v : '');
  return {
    id: str(a && a.id),
    label: str(a && a.label),
    dir: str(a && a.dir),
    cwd: str(a && a.cwd),
    branch: a && typeof a.branch === 'string' ? a.branch : null,
    isMain: !(a && a.isMain === false),
    remote: !!(a && a.remote),
    status: str(a && a.status),
    dormant: !!(a && a.dormant),
  };
}

// Invoke-style round trip to the renderer: it runs spawn/resume/kill and
// answers on 'remote:command-result'.
function rendererCommand(op, args, { timeoutMs = RENDERER_COMMAND_TIMEOUT_MS } = {}) {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) {
    return Promise.reject(new Error('Desktop window is not available.'));
  }
  const reqId = ++commandSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingCommands.delete(reqId);
      reject(new Error('Desktop did not respond.'));
    }, timeoutMs);
    pendingCommands.set(reqId, { resolve, reject, timer });
    sendToRenderer('remote:command', { reqId, op, args });
  });
}

// A remote spawn may only target a saved project/workspace root (never just
// any dir this process once spawned into), and for a project only that root or
// one of its registered worktrees.
async function validateRemoteSpawn(dir, cwd) {
  const d = normPath(dir);
  const c = normPath(cwd);
  if (loadWorkspaces().some((w) => normPath(w.dir) === d)) {
    if (c !== d) throw new Error('A workspace agent must run in the workspace folder.');
    return;
  }
  if (!loadProjects().some((p) => normPath(p.dir) === d)) throw new Error('Unknown project.');
  if (c === d) return;
  const worktrees = await listWorktrees(dir);
  if (!worktrees.some((w) => normPath(w.path) === c)) throw new Error('Not a worktree of this project.');
}

// ---------------------------------------------------------------------------
// `/command`: config / spawn / forget for the /cc-manage and
// /cc-clean-worktrees skills, called through hooks/cc.js from inside a CC
// session (same per-agent secret as /event). The logic and its guards live in
// ccommand.js; this only plugs in the main-process pieces.
// ---------------------------------------------------------------------------

const CLAUDE_JSON = path.join(os.homedir(), '.claude.json');

const commandRunner = createCommandRunner({
  roots: loadPathRoots,
  projects: loadProjects,
  workspaces: loadWorkspaces,
  agents: () => remoteAgents.list,
  isGit: (dir) => isGitRepo(dir),
  defaultRef: (dir) => resolveDiffBase(dir),
  // The project's own folder, or one of its linked worktrees. Compared with
  // ccpaths.normPath (realpath), since the caller's path may be spelled
  // differently from what git recorded.
  validateWorktreeSpawn: async (dir, cwd) => {
    if (ccPaths.normPath(dir) === ccPaths.normPath(cwd)) return;
    if (!(await worktreeCheck.isRegisteredWorktreeOf(dir, cwd))) throw new Error('Not a worktree of this project.');
  },
  registerWorkspace: async (dir) => {
    const rec = createWorkspace({ parent: dir, useParent: true });
    if (rec && rec.dir) sendToRenderer('projects:changed');
    return rec;
  },
  trust: async (paths) => ensureTrusted(CLAUDE_JSON, paths),
  worktreeBranchOf: worktreeCheck.worktreeBranchOf,
  deleteMergedBranch: worktreeCheck.deleteMergedBranch,
  rendererCommand,
  isDirectory: (p) => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
  log,
});

function runCommand(agentId, op, args) {
  return commandRunner.run(agentId, op, args);
}

const REMOTE_RPC = {
  'projects.list': () => loadProjects().map(enrich),
  'workspaces.list': () => loadWorkspaces().map(enrich),
  'worktrees.list': ({ dir }) => (isKnownDir(dir) ? listWorktrees(dir) : []),
  spawn: async ({ dir, cwd, cols, rows }) => {
    await validateRemoteSpawn(dir, cwd);
    return rendererCommand('spawn', { dir, cwd, cols, rows });
  },
  resume: ({ id, cols, rows }) => rendererCommand('resume', { id, cols, rows }),
  kill: ({ id }) => rendererCommand('kill', { id }),
  'git.diffstat': ({ cwd }) => gitDiffStat(cwd),
  'git.diff': ({ cwd, mode }) => gitDiff(cwd, mode),
  'git.fetch': ({ cwd }) => gitFetch(cwd),
  'git.pull': ({ cwd }) => gitPull(cwd),
  'agent.rename': ({ id, name }) => rendererCommand('rename', { id, name: name.trim() }),
  // Stops the agent, waits for it to exit and may run git: far over 5s.
  'agent.forget': ({ id, deleteWorktree = false, deleteBranch = false, force = false }) =>
    rendererCommand('forget', { id, deleteWorktree, deleteBranch, force }, { timeoutMs: 120000 }),
  'fs.list': ({ path: p }) => remotefs.listDirs(p),
  'project.add': async ({ dir }) => {
    if (!(await remotefs.isDirectory(dir))) throw new Error('Folder not found.');
    const projects = addProjectDir(path.resolve(dir));
    sendToRenderer('projects:changed');
    return projects.map(enrich);
  },
  'workspace.create': async ({ parent, name, useParent }) => {
    if (!(await remotefs.isDirectory(parent))) throw new Error('Folder not found.');
    const res = createWorkspace({ parent: path.resolve(parent), name, useParent });
    if (res.error) throw new Error(res.error);
    sendToRenderer('projects:changed');
    return res;
  },
  transcript: async ({ id }) => {
    const { sessionId } = await rendererCommand('session', { id });
    if (!sessionId) return { entries: [] }; // no prompt sent yet
    return { entries: transcript.parseTranscript(await readTranscriptTail(sessionId)) };
  },
};

// Claude Code keeps each session at ~/.claude/projects/<encoded cwd>/<id>.jsonl.
// Session ids are UUIDs, so look the file up by name instead of re-deriving
// Claude Code's folder encoding.
const TRANSCRIPT_TAIL_BYTES = 8 * 1024 * 1024;
async function readTranscriptTail(sessionId) {
  if (!transcript.isSessionId(sessionId)) throw new Error('Invalid session.');
  const root = path.join(os.homedir(), '.claude', 'projects');
  let dirs = [];
  try {
    dirs = await fs.promises.readdir(root, { withFileTypes: true });
  } catch {
    throw new Error('No Claude Code transcripts found.');
  }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const file = path.join(root, d.name, `${sessionId}.jsonl`);
    let fh;
    try {
      fh = await fs.promises.open(file, 'r');
    } catch {
      continue;
    }
    try {
      const { size } = await fh.stat();
      const start = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
      const buf = Buffer.alloc(size - start);
      await fh.read(buf, 0, buf.length, start);
      const text = buf.toString('utf8');
      // A tail read starts mid-line: drop the partial first line.
      return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
    } finally {
      await fh.close();
    }
  }
  throw new Error('Transcript not found.');
}

// Methods and args were already validated by remoteproto.parseClientFrame.
async function remoteRpc(method, args) {
  return REMOTE_RPC[method](args);
}

function remoteConfigView() {
  const cfg = loadRemoteConfig();
  return {
    enabled: cfg.enabled,
    port: cfg.port,
    bindHost: cfg.bindHost,
    advertisedHost: cfg.advertisedHost,
    effectiveHost: effectiveAdvertisedHost(cfg),
    hostOptions: remoteHostOptions(),
    status: remote.status,
    error: remote.error,
    fingerprint: remote.fingerprint,
    clients: remote.server ? remote.server.clients() : [],
    push: {
      configured: !!getFcm(),
      projectId: getFcm()?.projectId ?? null,
      phoneRegistered: !!cfg.pushToken,
      error: pushError,
    },
  };
}

function validateRemotePatch(patch) {
  const out = {};
  if ('enabled' in patch) out.enabled = !!patch.enabled;
  if ('port' in patch) {
    if (!Number.isInteger(patch.port) || patch.port < 1024 || patch.port > 65535) {
      throw new Error('Port must be a whole number between 1024 and 65535.');
    }
    out.port = patch.port;
  }
  if ('bindHost' in patch) {
    if (!net.isIP(String(patch.bindHost))) throw new Error('Bind address must be an IP address (e.g. 0.0.0.0).');
    out.bindHost = String(patch.bindHost);
  }
  if ('advertisedHost' in patch) {
    const h = String(patch.advertisedHost || '').trim();
    if (h && !/^[A-Za-z0-9.-]{1,253}$/.test(h) && !net.isIP(h)) {
      throw new Error('Advertised host must be an IP address or host name.');
    }
    out.advertisedHost = h;
  }
  return out;
}

function registerRemoteIpc() {
  ipcMain.on('remote:agents', (_e, snap) => {
    if (!snap || !Number.isInteger(snap.seq) || !Array.isArray(snap.list)) return;
    if (snap.seq <= rendererSeq) return; // out of order within this renderer lifetime
    rendererSeq = snap.seq;
    publishAgents({ desktopUi: true, list: snap.list.map(sanitizeAgent).filter((a) => a.id) });
  });

  ipcMain.on('remote:command-result', (_e, { reqId, ok, result, error } = {}) => {
    const p = pendingCommands.get(reqId);
    if (!p) return;
    pendingCommands.delete(reqId);
    clearTimeout(p.timer);
    if (ok) p.resolve(result ?? null);
    else p.reject(new Error(typeof error === 'string' && error ? error : 'Command failed.'));
  });

  // -- Default roots (Settings → General) ----------------------------------

  ipcMain.handle('paths:getConfig', () => ({ ...loadPathRoots(), error: null }));

  // Checked against the registered projects; a rejected patch changes nothing
  // and returns the current roots with `error` naming the failed rule.
  ipcMain.handle('paths:setConfig', (_e, patch = {}) => {
    const current = loadPathRoots();
    let projects;
    try {
      projects = loadProjects();
    } catch (err) {
      return { ...current, error: errMsg(err) };
    }
    const r = ccPaths.validateRootsPatch(patch, {
      isDirectory: (p) => {
        try {
          return fs.statSync(p).isDirectory();
        } catch {
          return false;
        }
      },
      home: os.homedir(),
      projects,
      current,
    });
    if (!r.ok) return { ...current, error: r.error };
    try {
      ccPaths.saveRoots(PATHS_FILE, r.roots);
    } catch (err) {
      log.error('paths', 'could not save paths.json', err);
      return { ...current, error: `Could not save: ${errMsg(err)}` };
    }
    return { ...r.roots, error: null };
  });

  // Folder dialog for one root; the caller then saves it via paths:setConfig.
  ipcMain.handle('paths:pickRoot', async (_e, key) => {
    const titles = { worktreeRoot: 'Choose the Worktrees folder', workspaceRoot: 'Choose the Workspaces folder' };
    if (!Object.prototype.hasOwnProperty.call(titles, key)) return { error: 'Unknown setting.' };
    const start = usableRoot(loadPathRoots()[key]);
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
      title: titles[key],
      ...(start ? { defaultPath: start } : {}),
    });
    if (canceled || !filePaths[0]) return { canceled: true };
    return { path: filePaths[0] };
  });

  ipcMain.handle('remote:getConfig', () => remoteConfigView());

  ipcMain.handle('remote:setConfig', async (_e, patch = {}) => {
    let changes;
    try {
      changes = validateRemotePatch(patch);
    } catch (err) {
      return { ...remoteConfigView(), error: err.message };
    }
    saveRemoteConfig({ ...loadRemoteConfig(), ...changes });
    if (loadRemoteConfig().enabled) await startRemote();
    else await stopRemote();
    return remoteConfigView();
  });

  // Rotate token + cert: every paired phone must re-pair. Connected clients are
  // closed with CLOSE_REVOKED first so they stop retrying with the old token.
  ipcMain.handle('remote:regenerate', async () => {
    if (!safeStorage.isEncryptionAvailable()) {
      return { ...remoteConfigView(), error: 'OS encryption is unavailable.' };
    }
    const cfg = loadRemoteConfig();
    if (remote.server) remote.server.closeAll(CLOSE_REVOKED, 'pairing revoked');
    const token = rotateRemoteToken(cfg);
    saveRemoteConfig({ ...loadRemoteConfig(), pushToken: '' }); // paired phones must register again
    const pems = await regenerateCert(REMOTE_CERT_DIR, { hosts: [effectiveAdvertisedHost(cfg)] });
    remote.fingerprint = pems.fingerprint;
    if (remote.server) {
      activeRemoteToken = token;
      remote.server.setSecureContext({ cert: pems.cert, key: pems.key });
    }
    log.info('remote', 'pairing token and certificate regenerated');
    return remoteConfigView();
  });

  ipcMain.handle('remote:testPush', async () => ({
    result: await sendPush({ type: 'test' }),
    config: remoteConfigView(),
  }));

  ipcMain.handle('remote:disconnectAll', () => {
    if (remote.server) remote.server.closeAll(CLOSE_KICKED, 'disconnected by desktop');
    return remoteConfigView();
  });

  // The pairing code and its QR image (rendered here so the renderer CSP can
  // stay script-src 'self'). Only while listening, when the fingerprint and
  // token are known to match what the server presents.
  ipcMain.handle('remote:getPairing', async () => {
    if (remote.status !== 'listening' || !activeRemoteToken || !remote.fingerprint) {
      return { error: 'Remote access is not running.' };
    }
    const cfg = loadRemoteConfig();
    const host = effectiveAdvertisedHost(cfg);
    const url = `wss://${net.isIPv6(host) ? `[${host}]` : host}:${cfg.port}`;
    try {
      const code = remoteAuth.encodePairing({ v: 1, url, token: activeRemoteToken, certSha256: remote.fingerprint });
      const qr = await QRCode.toDataURL(code, { errorCorrectionLevel: 'M', margin: 1, width: 220 });
      return { code, qr, url };
    } catch (err) {
      return { error: err.message };
    }
  });
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 720,
    backgroundColor: '#0e0e10',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // Never let window.open (or a target=_blank link) spawn a second, unmanaged
  // BrowserWindow — there is no legitimate use of a new window here. http(s)
  // targets go to the system browser instead (links in the docs viewer frame,
  // whose <base> is target=_blank, land here); everything else is dropped.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // Block any renderer-initiated top-level navigation (e.g. a compromised
  // renderer setting window.location). The only real navigation — the initial
  // loadFile below — is issued from the main process and does not fire this
  // event, so this can safely deny unconditionally.
  mainWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  // A reload or renderer crash drops the agent registry the phone mirrors.
  mainWindow.webContents.on('did-start-loading', markDesktopUiGone);
  mainWindow.webContents.on('render-process-gone', markDesktopUiGone);
  mainWindow.loadFile(path.join('renderer', 'index.html'));
}

// Single-instance lock. A second launch would race the first on the JSON
// stores (projects.json / workspaces.json), so bail out early and hand focus
// back to the window that already owns them.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  // A second instance would race the first on the JSON stores. app.quit() is
  // async and does not halt this script, so we MUST NOT fall through to
  // registerIpc()/startServer()/createWindow() below — guard the whole bootstrap.
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null); // no File/Edit/View/Window/Help bar
    registerIpc();
    await startServer();
    createWindow();
    log.info('main', `app ready — logging to ${log.logFilePath()}`);
    // safeStorage (the token at rest) is only usable after ready.
    await startRemote();
    // Sleep leaves established phone sockets half-open; ping them right away
    // on wake instead of waiting for the next heartbeat tick.
    powerMonitor.on('resume', () => remote.server?.heartbeat());
    await ensureHooksInstalled();
    await ensureSkillsInstalled();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  stopRemote();
  featureWatcher.dispose();
  for (const term of agents.values()) term.kill();
  if (process.platform !== 'darwin') app.quit();
});
