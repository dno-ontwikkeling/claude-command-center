// IPC boundary contract. Documents the `window.api` surface exposed by preload.js
// and the result shapes returned by the main-process handlers, so editors/tsc can
// check renderer usage against a single source of truth. Not a runtime artifact.

/** A git/tool action result: ok on success, or an error message. */
export interface OpResult {
  ok?: boolean;
  /** git stdout worth showing the user (e.g. fetch/pull summary). */
  out?: string;
  /** human-readable failure message when the op did not succeed. */
  error?: string;
}

/** `worktree:remove` — distinguishes a hard git refusal from incomplete on-disk cleanup. */
export interface RemoveWorktreeResult extends OpResult {
  /** git removed the worktree but the folder could not be fully deleted (locked). */
  cleanupIncomplete?: boolean;
}

/** `git:delete-branch` — `cancelled` when the user declined the force-delete prompt. */
export interface DeleteBranchResult extends OpResult {
  cancelled?: boolean;
}

/** `git:diff` — success carries the raw diff text; failure carries an error message. */
export type DiffResult =
  | {
      ok: true;
      /** raw unified diff text (parsed by renderer/diff-parse.mjs). */
      diff: string;
      /** base ref the branch diff was computed against ('branch' mode only). */
      base?: string;
    }
  | {
      ok: false;
      error: string;
    };

/** A file type the Docs panel can list and render. */
export type DocExt = '.md' | '.html' | '.txt';

/** The workflow lifecycle word from a feature's `Phase:` line. */
type WorkflowPhase = 'brainstorm' | 'plan' | 'work' | 'review' | 'done';

/** `workflow:features` — one feature folder; `phase` is null when it has no `Phase:` line. */
interface WorkflowFeature {
  slug: string;
  phase: WorkflowPhase | null;
}

/** `workflow:phase` — `rel` is the doc the phase came from (`.workflow/<slug>/plan.md` or `spec.md`). */
interface WorkflowFeatureState {
  slug: string;
  phase: WorkflowPhase | null;
  rel: string;
  done: number;
  total: number;
}

/** One doc in a configured folder or its archive/ (`docs:list`). */
export interface DocEntry {
  /** relative to the agent cwd, '/' separated: "plans/x.md", "plans/archive/x.md", "README.md" */
  rel: string;
  /** the configured folder it came from: "plans", "docs/api", "." (project root) */
  folder: string;
  /** true when it sits in <folder>/archive/ */
  archived: boolean;
  mtimeMs: number;
  size: number;
}

/** `docs:list` — the project's configured folders (display order), file types and their docs. */
export interface DocList {
  folders: string[];
  exts: DocExt[];
  docs: DocEntry[];
}

export type DocResult = { ok: true; html: string } | { ok: false; error: string };

export type DocAction = 'archive' | 'restore' | 'trash' | 'open' | 'reveal';

/** `docs:action` — `rel` is the doc's new location after archive/restore. */
export type DocActionResult = { ok: true; rel?: string } | { ok: false; error: string };

/** `docs:config-set` — the normalized config that was saved. */
export type DocConfigResult = { ok: true; folders: string[]; exts: DocExt[] } | { ok: false; error: string };

export interface DiffStat {
  added: number;
  removed: number;
}

export interface Project {
  dir: string;
  name: string;
  isGit?: boolean;
  type?: 'node' | 'dotnet' | 'go' | 'rust' | 'python' | null;
  /** Docs panel folders for this project or workspace; absent = plans + reviews. */
  docFolders?: string[];
  /** Docs panel file types for this project or workspace; absent = .md + .html. */
  docExts?: DocExt[];
}

export interface Worktree {
  path: string;
  branch: string | null;
  isMain?: boolean;
  dirty?: number;
  ahead?: number;
  behind?: number;
  upstream?: string | null;
}

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

/** `branches:list` — local branches flagged for an existing worktree, remote branches
 * flagged for a matching local branch. No `worktrees` field (call `listWorktrees` separately). */
export interface BranchList {
  current: string | null;
  local: { name: string; hasWorktree: boolean }[];
  remote: { name: string; hasLocal: boolean }[];
}

/** `worktree:create` opts — `mode` selects the source; `base` only applies to `new`. */
export interface CreateWorktreeOpts {
  dir: string;
  mode: 'new' | 'local' | 'remote';
  branch: string;
  base?: string;
}

/** `worktree:create` — user cancelled the folder picker, or creation succeeded. */
export type CreateWorktreeResult = { canceled: true } | { error: string } | { path: string; branch: string };

/** `agent:spawn` opts — `resume` reopens a prior Claude session by id. `cols`/`rows`
 * set the initial pty size (a phone spawn passes the phone's size; default 80x30). */
export interface SpawnOpts {
  bypass?: boolean;
  resume?: string | null;
  cols?: number;
  rows?: number;
  /** which device the pty size belongs to (default: 'remote' when sized) */
  owner?: 'desktop' | 'remote';
  /** first prompt for a new session (max 8,000 characters, no NUL); ignored with `resume`. */
  prompt?: string;
}

/** `/command` spawn `feature`: track an existing feature folder, or pin the first one created. */
export type CommandFeature = { slug: string } | { new: true };

/** The feature an agent tracks (live agent and dormant record). */
export type AgentFeature = { mode: 'slug'; slug: string } | { mode: 'new'; since: number } | { mode: 'none' };

/** One agent as mirrored to the phone (renderer -> main -> phone). */
export interface RemoteAgent {
  id: string;
  label: string;
  dir: string;
  cwd: string;
  branch: string | null;
  /** false for a separate worktree (its folder can be deleted); true otherwise */
  isMain: boolean;
  status: string;
  dormant: boolean;
  /** the phone has control of this agent */
  remote: boolean;
}

/** `remote:agents` — renderer snapshot; `seq` increments per push within a renderer lifetime. */
export interface RemoteAgentsSnapshot {
  seq: number;
  list: RemoteAgent[];
}

/** `remote:command` — main asks the renderer to run a phone-initiated action. */
export type RemoteCommand =
  | {
      reqId: number;
      op: 'spawn';
      /** phone: cols/rows. `/command` (ccommand.js): prompt and kind instead. */
      args: {
        dir: string;
        cwd: string;
        cols?: number;
        rows?: number;
        prompt?: string;
        kind?: 'project' | 'workspace';
        /** `/command` only: the feature the session tracks (absent → none). */
        feature?: CommandFeature;
      };
    }
  | { reqId: number; op: 'resume'; args: { id: string; cols?: number; rows?: number } }
  | { reqId: number; op: 'kill'; args: { id: string } }
  | {
      reqId: number;
      op: 'forgetIds';
      /** `/command` forget: stop every listed session in `cwd`, then remove the worktree once. */
      args: { ids: string[]; cwd: string; dir: string; removeWorktree: boolean; force: boolean };
    };

/** `remote:command-result` — the renderer's answer; spawn/resume return the agent `{ id }`. */
export interface RemoteCommandResult {
  reqId: number;
  ok: boolean;
  result?: { id: string } | null;
  error?: string;
}

/** `remote:getConfig` and friends — settings plus live server state. `error` is a
 * listen failure, or a rejected setConfig patch. */
export interface RemoteConfig {
  enabled: boolean;
  port: number;
  bindHost: string;
  /** user override for the host in the pairing URL ('' = auto). */
  advertisedHost: string;
  /** the host the pairing URL will actually use. */
  effectiveHost: string;
  hostOptions: { address: string; iface: string; tailscale: boolean }[];
  status: 'off' | 'starting' | 'listening' | 'error';
  error: string | null;
  fingerprint: string | null;
  clients: { ip: string; since: number }[];
  /** Background alerts to the phone through Firebase Cloud Messaging. */
  push: {
    /** the sender key is built in (release builds). */
    configured: boolean;
    projectId: string | null;
    phoneRegistered: boolean;
    error: string | null;
  };
}

export interface RemoteConfigPatch {
  enabled?: boolean;
  port?: number;
  bindHost?: string;
  advertisedHost?: string;
}

/** `paths:getConfig` / `paths:setConfig` — the default roots ('' = unset).
 * `error` is a rejected setConfig patch; the roots are then unchanged. */
export interface PathsConfig {
  worktreeRoot: string;
  workspaceRoot: string;
  error: string | null;
}

export type PathRootKey = 'worktreeRoot' | 'workspaceRoot';

export type PathsConfigPatch = Partial<Record<PathRootKey, string>>;

/** `paths:pickRoot` — folder dialog for one root. */
export interface PickRootResult {
  path?: string;
  canceled?: boolean;
  error?: string;
}

/** The object exposed as `window.api` (see preload.js). */
export interface Api {
  // projects
  listProjects(): Promise<Project[]>;
  addProject(): Promise<Project[]>;
  removeProject(dir: string): Promise<Project[]>;
  reorderProjects(dirs: string[]): Promise<Project[]>;

  // workspaces (scratch folders, no git)
  listWorkspaces(): Promise<Project[]>;
  /** Step 1: pick a folder for a new workspace (existing folders allowed). */
  pickWorkspaceFolder(): Promise<{ path?: string; canceled?: boolean }>;
  /** Step 2: register it. `useParent` uses the picked folder as-is; otherwise
   * `name` is created as a subfolder under `parent`. */
  createWorkspace(opts: {
    parent: string;
    name?: string;
    useParent?: boolean;
  }): Promise<{ dir?: string; canceled?: boolean; error?: string }>;
  removeWorkspace(dir: string, opts?: { deleteFolder?: boolean }): Promise<{ workspaces: Project[]; error?: string }>;
  reorderWorkspaces(dirs: string[]): Promise<Project[]>;

  // worktrees
  listWorktrees(dir: string): Promise<Worktree[]>;
  listBranches(dir: string): Promise<BranchList>;
  createWorktree(opts: CreateWorktreeOpts): Promise<CreateWorktreeResult>;
  removeWorktree(dir: string, path: string, force?: boolean): Promise<RemoveWorktreeResult>;
  gitFetch(cwd: string): Promise<OpResult>;
  gitPull(cwd: string): Promise<OpResult>;
  gitDiffStat(cwd: string): Promise<DiffStat>;
  gitDiff(cwd: string, mode: 'wip' | 'branch'): Promise<DiffResult>;
  /** `dir` = the agent's project/workspace root, which owns the folder config. */
  listDocs(cwd: string, dir: string): Promise<DocList>;
  readDoc(cwd: string, dir: string, rel: string): Promise<DocResult>;
  docAction(opts: { cwd: string; dir: string; rel: string; action: DocAction }): Promise<DocActionResult>;
  setDocConfig(opts: { dir: string; folders: string[]; exts: DocExt[] }): Promise<DocConfigResult>;
  /** Native folder picker starting at `cwd`; `rel` is relative to it ('.' for cwd itself). */
  pickDocFolder(cwd: string): Promise<{ rel?: string; canceled?: boolean; error?: string }>;
  gitBranch(cwd: string): Promise<string | null>;
  gitDeleteBranch(dir: string, branch: string, opts?: { noPrompt?: boolean }): Promise<DeleteBranchResult>;
  openExternal(url: string): Promise<void>;
  openInVS(cwd: string): Promise<OpResult>;
  openInVSCode(cwd: string): Promise<OpResult>;
  openInExplorer(cwd: string): Promise<OpResult>;

  // clipboard
  readClipboard(): string;
  writeClipboard(text: string): void;

  // logging (renderer -> main log file)
  log(level: LogLevel, args: unknown[]): void;

  // git-change watchers
  setWatchDirs(dirs: string[]): void;
  onGitChanged(cb: (payload: { dir: string | null }) => void): void;

  // workflow phase at a glance. `dir` = the owning project/workspace root, `cwd` = the agent's folder
  // (a worktree of `dir` is accepted). Every call resolves to null when refused: unknown cwd,
  // invalid slug, or a non-finite `since`.
  /** Features under `<cwd>/.workflow/`, `done` ones last; null when refused. */
  workflowFeatures(dir: string, cwd: string): Promise<WorkflowFeature[] | null>;
  /** One feature's phase and step count; null when refused or the feature is missing/archived. */
  workflowPhase(dir: string, cwd: string, slug: string): Promise<WorkflowFeatureState | null>;
  /** Slug of the earliest feature created at or after `since` (epoch ms, 2 s slack); null when none or refused. */
  workflowPin(dir: string, cwd: string, since: number): Promise<string | null>;
  /** `<dir>/.workflow` changed for these watched folders (state/ and memory/ writes send nothing). */
  onWorkflowChanged(cb: (payload: { dirs: string[] }) => void): void;

  // agents
  spawn(id: string, cwd: string, opts: SpawnOpts): Promise<void>;
  restart(id: string, cwd: string, opts: SpawnOpts): Promise<boolean>;
  sendInput(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  kill(id: string): void;

  // streams (main -> renderer)
  onData(cb: (p: { id: string; data: string }) => void): void;
  /** exitCode is set on a natural pty exit; error is set when the spawn itself failed (never both). */
  onExit(cb: (p: { id: string; exitCode?: number; error?: string }) => void): void;
  onEvent(
    cb: (p: { agentId: string; status?: string; sessionId?: string; event?: string; message?: string }) => void
  ): void;
  /** pty size ownership flipped (the phone resized it, or the desktop took it back). */
  onSizeOwner(cb: (p: { id: string; owner: 'desktop' | 'remote' }) => void): void;
  onProjectsChanged(cb: () => void): void;

  // default worktree/workspace roots (Settings → General)
  getPathsConfig(): Promise<PathsConfig>;
  setPathsConfig(patch: PathsConfigPatch): Promise<PathsConfig>;
  pickPathRoot(key: PathRootKey): Promise<PickRootResult>;

  // remote access (phone app)
  getRemoteConfig(): Promise<RemoteConfig>;
  setRemoteConfig(patch: RemoteConfigPatch): Promise<RemoteConfig>;
  /** Rotate token + certificate; every paired phone must re-pair. */
  regenerateRemote(): Promise<RemoteConfig>;
  disconnectRemoteClients(): Promise<RemoteConfig>;
  /** Push a test alert to the phone. */
  testRemotePush(): Promise<{ result: 'ok' | 'skipped' | 'error'; config: RemoteConfig }>;
  /** The string the pairing QR encodes, while the server is listening. */
  getRemotePairing(): Promise<{ code?: string; qr?: string; url?: string; error?: string }>;
  pushRemoteAgents(snapshot: RemoteAgentsSnapshot): void;
  onRemoteCommand(cb: (cmd: RemoteCommand) => void): void;
  sendRemoteCommandResult(result: RemoteCommandResult): void;
}

declare global {
  interface Window {
    api: Api;
  }
}
