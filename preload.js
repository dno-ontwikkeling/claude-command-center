'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * The renderer-facing API. Shape is defined once in types/ipc.d.ts (as
 * window.api). `npm run typecheck` checks THIS object literal (via the
 * `@type` annotation below) against that contract, so a preload pass-through
 * whose `ipcRenderer.invoke(channel, ...)` return shape drifts from the
 * matching Api method here is caught at the preload<->contract boundary
 * (see types/electron.d.ts's InvokeChannelMap). Renderer call sites
 * (renderer/**\/*.js) and the main-process handlers themselves (main.js) are
 * NOT part of this typecheck — they are plain, unchecked JS, so drift
 * introduced purely in main.js's handler bodies, or in how renderer code
 * consumes window.api, will not be caught here.
 * @type {import('./types/ipc').Api}
 */
const api = {
  // projects
  listProjects: () => ipcRenderer.invoke('projects:list'),
  addProject: () => ipcRenderer.invoke('projects:add'),
  removeProject: (dir) => ipcRenderer.invoke('projects:remove', dir),
  reorderProjects: (dirs) => ipcRenderer.invoke('projects:reorder', dirs),

  // workspaces (scratch folders, no git)
  listWorkspaces: () => ipcRenderer.invoke('workspaces:list'),
  pickWorkspaceFolder: () => ipcRenderer.invoke('workspaces:pickFolder'),
  createWorkspace: (opts) => ipcRenderer.invoke('workspaces:create', opts),
  removeWorkspace: (dir, opts) => ipcRenderer.invoke('workspaces:remove', dir, opts),
  reorderWorkspaces: (dirs) => ipcRenderer.invoke('workspaces:reorder', dirs),

  // worktrees
  listWorktrees: (dir) => ipcRenderer.invoke('projects:worktrees', dir),
  listBranches: (dir) => ipcRenderer.invoke('branches:list', dir),
  createWorktree: (opts) => ipcRenderer.invoke('worktree:create', opts),
  removeWorktree: (dir, path, force) => ipcRenderer.invoke('worktree:remove', { dir, path, force }),
  gitFetch: (cwd) => ipcRenderer.invoke('git:fetch', cwd),
  gitPull: (cwd) => ipcRenderer.invoke('git:pull', cwd),
  gitDiffStat: (cwd) => ipcRenderer.invoke('git:diffstat', cwd),
  gitDiff: (cwd, mode) => ipcRenderer.invoke('git:diff', { cwd, mode }),
  listDocs: (cwd, dir) => ipcRenderer.invoke('docs:list', { cwd, dir }),
  readDoc: (cwd, dir, rel) => ipcRenderer.invoke('docs:read', { cwd, dir, rel }),
  docAction: (opts) => ipcRenderer.invoke('docs:action', opts),
  setDocConfig: (opts) => ipcRenderer.invoke('docs:config-set', opts),
  pickDocFolder: (cwd) => ipcRenderer.invoke('docs:pick-folder', cwd),
  gitBranch: (cwd) => ipcRenderer.invoke('git:branch', cwd),
  gitDeleteBranch: (dir, branch, { noPrompt = false } = {}) =>
    ipcRenderer.invoke('git:delete-branch', { dir, branch, noPrompt }),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  openInVS: (cwd) => ipcRenderer.invoke('vs:open', cwd),
  openInVSCode: (cwd) => ipcRenderer.invoke('code:open', cwd),
  openInExplorer: (cwd) => ipcRenderer.invoke('explorer:open', cwd),

  // clipboard — bridged through main; the sandboxed preload has no `clipboard`
  // module. Read stays synchronous (sendSync) to match the renderer's usage.
  readClipboard: () => ipcRenderer.sendSync('clipboard:read'),
  writeClipboard: (text) => ipcRenderer.send('clipboard:write', text),

  // logging (renderer -> main log file)
  log: (level, args) => ipcRenderer.send('log', { level, args }),

  // git-change watchers: register the dirs to watch; main pushes 'git:changed'
  setWatchDirs: (dirs) => ipcRenderer.send('watch:set', dirs),
  onGitChanged: (cb) => ipcRenderer.on('git:changed', (_e, payload) => cb(payload)),

  // workflow phase at a glance: features of a folder's .workflow/, one
  // feature's phase and step count, the first feature created since a time.
  // `dir` is the owning project/workspace; each resolves to null when refused.
  workflowFeatures: (dir, cwd) => ipcRenderer.invoke('workflow:features', { dir, cwd }),
  workflowPhase: (dir, cwd, slug) => ipcRenderer.invoke('workflow:phase', { dir, cwd, slug }),
  workflowPin: (dir, cwd, since) => ipcRenderer.invoke('workflow:pin', { dir, cwd, since }),
  onWorkflowChanged: (cb) => ipcRenderer.on('workflow:changed', (_e, payload) => cb(payload)),

  // agents
  spawn: (id, cwd, opts) => ipcRenderer.invoke('agent:spawn', { id, cwd, opts }),
  // Restart in place (same id) with new opts; resolves true once running.
  restart: (id, cwd, opts) => ipcRenderer.invoke('agent:restart', { id, cwd, opts }),
  sendInput: (id, data) => ipcRenderer.send('agent:input', { id, data }),
  resize: (id, cols, rows) => ipcRenderer.send('agent:resize', { id, cols, rows }),
  kill: (id) => ipcRenderer.send('agent:kill', { id }),

  // streams (main -> renderer)
  onData: (cb) => ipcRenderer.on('agent:data', (_e, p) => cb(p)),
  onExit: (cb) => ipcRenderer.on('agent:exit', (_e, p) => cb(p)),
  onEvent: (cb) => ipcRenderer.on('agent:event', (_e, p) => cb(p)),
  onSizeOwner: (cb) => ipcRenderer.on('agent:sizeOwner', (_e, p) => cb(p)),
  // A project or workspace was added from the phone: re-read the lists.
  onProjectsChanged: (cb) => ipcRenderer.on('projects:changed', () => cb()),

  // default worktree/workspace roots (Settings → General)
  getPathsConfig: () => ipcRenderer.invoke('paths:getConfig'),
  setPathsConfig: (patch) => ipcRenderer.invoke('paths:setConfig', patch),
  pickPathRoot: (key) => ipcRenderer.invoke('paths:pickRoot', key),

  // remote access (phone app)
  getRemoteConfig: () => ipcRenderer.invoke('remote:getConfig'),
  setRemoteConfig: (patch) => ipcRenderer.invoke('remote:setConfig', patch),
  regenerateRemote: () => ipcRenderer.invoke('remote:regenerate'),
  testRemotePush: () => ipcRenderer.invoke('remote:testPush'),
  disconnectRemoteClients: () => ipcRenderer.invoke('remote:disconnectAll'),
  getRemotePairing: () => ipcRenderer.invoke('remote:getPairing'),
  pushRemoteAgents: (snapshot) => ipcRenderer.send('remote:agents', snapshot),
  onRemoteCommand: (cb) => ipcRenderer.on('remote:command', (_e, p) => cb(p)),
  sendRemoteCommandResult: (result) => ipcRenderer.send('remote:command-result', result),
};

contextBridge.exposeInMainWorld('api', api);
