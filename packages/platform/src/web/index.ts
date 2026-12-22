import { defaultCapabilities } from '../capabilities.js'
import type {
  Attachment,
  ApprovalDecision,
  ApprovalScope,
  CreateSessionParams,
  GridPanel,
  NormalizedEvent,
  SavedCommand,
  ToolName,
  QuestionAnswer,
  UpdateSettingsParams,
  GitSource,
  UsageHistoryBy,
} from '@cc/protocol/client'
import type {
  AgentPort,
  AlertKind,
  AppToolResult,
  ConnectionState,
  MachineRef,
  Platform,
  PlatformCapabilities,
  ProjectPort,
  SystemPort,
  Unsubscribe,
} from '../ports/index.js'
import { SUBAGENT_STEPS_PAGE, type StoredMessage } from '@cc/protocol/client'
import { isAppToolResult } from '../app-tool-result.js'
import { RpcClient } from './rpc-client.js'

export type WebPlatformOptions = {
  onEndpointChange?: (cb: (info: { port: number; token: string }) => void) => Unsubscribe
  hostUrl?: string
  token: string
  WebSocketImpl?: typeof WebSocket
  devTabKey?: () => string | null
  nativeFiles?: {
    trash(absPath: string): Promise<void>
    reveal(absPath: string): Promise<void>
    openReport?(folder: string): Promise<void>
  }
  capabilities?: Partial<PlatformCapabilities>
  onRpcClient?: (rpc: RpcClient) => void
}

const on = (machine?: MachineRef) => (machine ? { machine } : {})

const done = (p: Promise<unknown>): Promise<void> => p.then(() => {})

class WebAgentPort implements AgentPort {
  constructor(private rpc: RpcClient) {}
  createSession(params: CreateSessionParams) {
    return this.rpc.call('agents.createSession', params)
  }
  send(sessionId: string, text: string, attachments?: Attachment[]) {
    return done(this.rpc.call('agents.send', { sessionId, text, attachments }))
  }
  saveAttachment(sessionId: string, name: string, mime: string, dataBase64: string) {
    return this.rpc.call('attachments.save', { sessionId, name, mime, dataBase64 })
  }
  respondApproval(
    sessionId: string,
    requestId: string,
    decision: ApprovalDecision,
    scope?: ApprovalScope,
    matcher?: string,
  ) {
    return done(this.rpc.call('agents.respondApproval', { sessionId, requestId, decision, scope, matcher }))
  }
  answerQuestion(sessionId: string, requestId: string, answers: QuestionAnswer[]) {
    return done(this.rpc.call('agents.answerQuestion', { sessionId, requestId, answers }))
  }
  reorderSessions(projectId: string, orderedIds: string[]) {
    return this.rpc.call('sessions.reorder', { projectId, orderedIds })
  }

  assistant() {
    return this.rpc.call('assistant.get', {})
  }
  assistantPeek() {
    return this.rpc.call('assistant.peek', {})
  }
  configureAssistant(tool: ToolName) {
    return done(this.rpc.call('assistant.configure', { tool }))
  }
  resetAssistant() {
    return this.rpc.call('assistant.reset', {})
  }
  switchTool(sessionId: string, tool: ToolName) {
    return this.rpc.call('agents.switchTool', { sessionId, tool })
  }
  grid() {
    return this.rpc.call('grid.get', { tagged: true })
  }

  setGridView(panels: GridPanel[]) {
    return this.rpc.call('grid.set', { panels })
  }

  models(tool: ToolName, machine?: MachineRef) {
    return this.rpc.call('agents.models', { tool, ...on(machine) })
  }

  interrupt(sessionId: string) {
    return done(this.rpc.call('agents.interrupt', { sessionId }))
  }
  stopBackgroundTask(sessionId: string, taskId: string) {
    return done(this.rpc.call('agents.stopBackgroundTask', { sessionId, taskId }))
  }
  clearBackgroundTasks(sessionId: string) {
    return done(this.rpc.call('agents.clearBackgroundTasks', { sessionId }))
  }
  restartSession(sessionId: string) {
    return this.rpc.call('agents.restartSession', {
      sessionId,
    })
  }
  updateSettings(sessionId: string, settings: Omit<UpdateSettingsParams, 'sessionId'>) {
    return this.rpc.call('agents.updateSettings', { sessionId, ...settings })
  }
  async autoCompact(sessionId: string) {
    return this.rpc.call('agents.autoCompact', { sessionId })
  }
  async worktreeStatus(sessionId: string) {
    return this.rpc.call('agents.worktreeStatus', { sessionId })
  }
  async exportHandoffRecord(sessionId: string, toTool?: ToolName) {
    return this.rpc.call('agents.exportHandoffRecord', { sessionId, toTool })
  }
  async handoff(sessionId: string, opts: { tool: ToolName; deleteOld: boolean }) {
    return this.rpc.call('agents.handoff', { sessionId, ...opts })
  }
  async mcpProposals() {
    return this.rpc.call('agents.mcpProposals', {})
  }
  resolveMcpProposal(name: string, approve: boolean) {
    return done(this.rpc.call('agents.resolveMcpProposal', { name, approve }))
  }
  async skillProposals() {
    return this.rpc.call('agents.skillProposals', {})
  }
  resolveSkillProposal(name: string, approve: boolean) {
    return done(this.rpc.call('agents.resolveSkillProposal', { name, approve }))
  }
  async assistantSkills() {
    return this.rpc.call('agents.assistantSkills', {})
  }
  deleteAssistantSkill(name: string) {
    return done(this.rpc.call('agents.deleteAssistantSkill', { name }))
  }

  deleteSession(sessionId: string, deleteWorktree = false, deleteExternal = false) {
    return done(this.rpc.call('agents.deleteSession', { sessionId, deleteWorktree, deleteExternal }))
  }
  archiveIfAtRest(sessionId: string, deleteExternal = false) {
    return this.rpc.call('agents.archiveIfAtRest', { sessionId, deleteExternal })
  }
  async archiveLosses(sessionId: string) {
    return (await this.rpc.call('agents.archiveLosses', { sessionId })).asks
  }
  listExternalSessions(projectId: string, tool: ToolName, limit = 30) {
    return this.rpc.call(
      'agents.listExternalSessions',
      { projectId, tool, limit },
    )
  }
  resumeSession(sessionId: string) {
    return this.rpc.call('agents.resumeSession', {
      sessionId,
    })
  }
  rename(sessionId: string, name: string) {
    return done(this.rpc.call('sessions.rename', { sessionId, name }))
  }
  setStarred(sessionId: string, starred: boolean) {
    return done(this.rpc.call('sessions.setStarred', { sessionId, starred }))
  }
  markRead(sessionId: string, seq: number) {
    return done(this.rpc.call('sessions.markRead', { sessionId, seq }))
  }
  clearError(sessionId: string, seq: number) {
    return this.rpc.call('sessions.clearError', { sessionId, seq })
  }
  stopContinue(sessionId: string) {
    return this.rpc.call('sessions.stopContinue', { sessionId })
  }
  listSessions() {
    return this.rpc.call('sessions.list', {})
  }
  loadMessages(sessionId: string, limit = 200, beforeSeq?: number, role?: StoredMessage['role']) {
    return this.rpc.call('messages.load', { sessionId, limit, beforeSeq, role })
  }
  loadSubagentMessages(sessionId: string, parentCallId: string, afterSeq?: number, limit = SUBAGENT_STEPS_PAGE) {
    return this.rpc.call('messages.subagent', { sessionId, parentCallId, afterSeq, limit })
  }
  subagentTrashed(sessionId: string, parentCallId: string) {
    return this.rpc.call('messages.subagentTrashed', { sessionId, parentCallId })
  }
  messageImage(sessionId: string, path: string) {
    return this.rpc.call('messages.image', { sessionId, path })
  }
  commands(sessionId: string) {
    return this.rpc.call('agents.commands', { sessionId })
  }
  usage(tool: ToolName, machine?: MachineRef, opts?: { settle?: boolean; poll?: boolean }) {
    return this.rpc.call('agents.usage', { tool, ...(opts?.settle ? { settle: true } : {}), ...(opts?.poll ? { poll: true } : {}), ...on(machine) })
  }
  usageHistory(range: { from: string; to: string; groupBy: 'day' | 'hour'; by: UsageHistoryBy; tool?: ToolName }, machine?: MachineRef) {
    return this.rpc.call('usage.history', { ...range, ...on(machine) })
  }
  capabilities(tool: ToolName, machine?: MachineRef) {
    return this.rpc.call('agents.capabilities', { tool, ...on(machine) })
  }
  detect(machine?: MachineRef) {
    return this.rpc.call('agents.detect', { ...on(machine) })
  }
  installTool(tool: ToolName, machine?: MachineRef) {
    return this.rpc.call('agents.installTool', { tool, ...on(machine) })
  }
  cancelInstallTool(tool: ToolName, machine?: MachineRef) {
    return this.rpc.call('agents.cancelInstallTool', { tool, ...on(machine) })
  }
  signInTool(tool: ToolName) {
    return this.rpc.call('agents.signIn', { tool })
  }
  cancelSignInTool(tool: ToolName) {
    return this.rpc.call('agents.cancelSignIn', { tool })
  }
  versions(force = false, machine?: MachineRef) {
    return this.rpc.call('agents.versions', { force, ...on(machine) })
  }
  setAutoApplyVersions(enabled: boolean, machine?: MachineRef) {
    return this.rpc.call('agents.setAutoApplyVersions', { enabled, ...on(machine) })
  }
  applyVersions(machine?: MachineRef) {
    return this.rpc.call('agents.applyVersions', { ...on(machine) })
  }
  sleepPolicy() {
    return this.rpc.call('agents.sleepPolicy', {})
  }
  setSleepPolicy(afterMinutes: number | null) {
    return this.rpc.call('agents.setSleepPolicy', { afterMinutes })
  }
  subscribe(handler: (e: NormalizedEvent, id?: string) => void): Unsubscribe {
    return this.rpc.onEvent(handler)
  }
  onConnectionChange(handler: (s: ConnectionState) => void): Unsubscribe {
    return this.rpc.onConnectionChange(handler)
  }
}

class WebProjectPort implements ProjectPort {
  constructor(private rpc: RpcClient) {}
  reorder(orderedIds: string[]) {
    return this.rpc.call('projects.reorder', { orderedIds })
  }
  add(path: string, machine?: MachineRef) {
    return this.rpc.call('projects.add', { path, ...on(machine) })
  }
  create(name: string, parent?: string, machine?: MachineRef, source?: GitSource) {
    return this.rpc.call('projects.create', { name, ...(parent ? { parent } : {}), ...(source ? { source } : {}), ...on(machine) })
  }
  createPreview(name: string, parent?: string, machine?: MachineRef, source?: GitSource) {
    return this.rpc.call('projects.createPreview', { name, ...(parent ? { parent } : {}), ...(source ? { source } : {}), ...on(machine) })
  }
  list() {
    return this.rpc.call('projects.list', {})
  }
  gitStatus(projectId: string) {
    return this.rpc.call('projects.gitStatus', { projectId })
  }
  remove(projectId: string, options: { deleteFiles?: boolean } = {}) {
    return this.rpc.call('projects.delete', { projectId, ...(options.deleteFiles ? { deleteFiles: true } : {}) })
  }
  deleteOutlook(projectId: string) {
    return this.rpc.call('projects.deleteOutlook', { projectId })
  }
  setCommands(projectId: string, commands: SavedCommand[]) {
    return this.rpc.call('projects.setCommands', { projectId, commands })
  }

  setWorktreeTrunk(projectId: string, baseBranch: string) {
    return done(this.rpc.call('worktrees.setTrunk', { projectId, baseBranch }))
  }
  setWorktreeSetup(projectId: string, setup: { command: string; copyFiles: string[] } | null) {
    return done(this.rpc.call('projects.setWorktreeSetup', { projectId, setup }))
  }
  setTrusted(projectId: string, trusted: boolean) {
    return done(this.rpc.call('projects.setTrusted', { projectId, trusted }))
  }
}

let askedNotifications = false

async function notificationRefusal(): Promise<string | null> {
  if (typeof Notification === 'undefined') return 'This browser has no notifications — use the desktop app'
  if (Notification.permission === 'default' && !askedNotifications) {
    askedNotifications = true
    await Promise.resolve(Notification.requestPermission()).catch(() => 'default')
  }
  if (Notification.permission === 'granted') return null
  return Notification.permission === 'denied'
    ? "Notifications are blocked for this page — allow them in the browser's site settings"
    : "Notifications are not allowed for this page yet — allow them in the browser's site settings"
}

class WebSystemPort implements SystemPort {
  private warned = false

  async notify(title: string, body: string) {
    const reason = await notificationRefusal()
    if (reason === null) {
      new Notification(title, { body })
      return
    }
    if (this.warned) return
    this.warned = true
    throw new Error(reason)
  }
  async alert(_kind: AlertKind, _sound: boolean) {}
  async setBadge(_count: number) {}
  async windowAction(): Promise<void> {
    throw new Error('A browser tab has no app window to minimize, maximize or close')
  }
  async startWindowDrag(): Promise<void> {}
  async setWindowAppearance(): Promise<void> {}

  async pickDirectory(): Promise<string | null> {
    return window.prompt('Enter the full path of the project directory', '')
  }
  async pickFile(opts: { title: string; extensions: string[] }): Promise<string | null> {
    return window.prompt(`${opts.title} — enter the full path (${opts.extensions.map((e) => `.${e}`).join(', ')})`, '')
  }
  async openInIde(_path: string, _line?: number) {
    throw new Error('A browser cannot open an IDE — use the desktop app')
  }
  async openUrl(url: string) {
    const tab = window.open(url, '_blank')
    if (!tab) throw new Error('The browser blocked the new tab — allow pop-ups for this page')
    tab.opener = null
  }
}

const NO_DESKTOP_TRASH = 'A browser has no trash — use the desktop app to delete files'
const NO_DESKTOP_REVEAL = 'A browser cannot open a file manager — use the desktop app'
const NO_DESKTOP_OPEN = 'A browser cannot open a file from this computer — use the desktop app'

function viewToolResult(r: { text: string; isError?: boolean; result?: unknown }): AppToolResult {
  const raw = r.result
  if (isAppToolResult(raw)) return raw
  return { content: [{ type: 'text', text: r.text }], isError: true }
}

export function createWebPlatform(opts: WebPlatformOptions): Platform {
  const url = new URL(opts.hostUrl ?? 'ws://127.0.0.1:5175')
  const rpc = new RpcClient({ url: url.toString(), token: opts.token, WebSocketImpl: opts.WebSocketImpl, ...(opts.devTabKey ? { devTabKey: opts.devTabKey } : {}) })
  opts.onRpcClient?.(rpc)
  rpc.connect()

  const unsubscribeEndpoint = opts.onEndpointChange?.((next) => {
    rpc.updateEndpoint(`ws://127.0.0.1:${next.port}`, next.token)
  })

  return {
    agents: new WebAgentPort(rpc),
    apps: {
      viewFrame: (appId, instanceId, { projectId = null, hostOrigin }) =>
        rpc.call('apps.viewFrame', { appId, projectId, instanceId, hostOrigin }),
      callTool: async (appId, tool, args, from) =>
        viewToolResult(await rpc.call('apps.invoke', { appId, name: tool, args, projectId: from?.projectId ?? null, instanceId: from?.instanceId })),
      readResource: (appId, uri, from) =>
        rpc.call('apps.readResource', { appId, projectId: from?.projectId ?? null, uri, instanceId: from?.instanceId }),
      list: () => rpc.call('apps.list', {}),
      openView: async (appId, projectId, machine, openKey, recover = false) => {
        const params = { appId, projectId, ...(machine ? { machine } : {}), lease: true }
        const v = recover && openKey
          ? await rpc.call('apps.recoverView', { ...params, openKey })
          : await rpc.call('apps.openView', { ...params, ...(openKey ? { openKey } : {}) })
        return isAppToolResult(v.toolResult) ? v : { ...v, toolResult: viewToolResult({ text: 'The app answered with a result this window cannot read' }) }
      },
      closeView: (instanceId) => done(rpc.call('apps.closeView', { instanceId })),
      holdViews: async (instanceIds) => (await rpc.call('apps.holdViews', { instanceIds })).missing,
      sendViewMessage: (sessionId, instanceId, text) => done(rpc.call('apps.viewMessage', { sessionId, instanceId, text })),
      inlineViews: (sessionId) => rpc.call('apps.inlineViews', { sessionId }),
      reopenInlineView: async (sessionId, callId) => {
        const { toolResult, ...v } = await rpc.call('apps.inlineReopen', { sessionId, callId })
        return { ...v, ...(isAppToolResult(toolResult) ? { toolResult } : {}) }
      },
      restart: (appId, projectId, machine) => done(rpc.call('apps.restart', { appId, projectId, ...on(machine) })),
      runs: (appId, projectId, limit, machine) => rpc.call('apps.runs', { appId, projectId, limit, ...on(machine) }),
      remove: (appId, projectId, machine) => done(rpc.call('apps.remove', { appId, projectId, ...on(machine) })),
      reach: (sessionId, appId, projectId) => rpc.call('apps.reach', { sessionId, appId, projectId }),
      permissions: (appId, projectId, machine) => rpc.call('apps.permissions', { appId, projectId, ...on(machine) }),
      forgetPermission: (appId, projectId, capability, machine) => done(rpc.call('apps.forgetPermission', { appId, projectId, capability, ...on(machine) })),
      usage: (appId, projectId, machine) => rpc.call('apps.usage', { appId, projectId, ...on(machine) }),
      setOff: (appId, projectId, off) => done(rpc.call('apps.setOff', { appId, projectId, off })),
      setSecret: (appId, projectId, name, value, machine) => done(rpc.call('apps.setSecret', { appId, projectId, name, value, ...on(machine) })),
      versions: (appId, projectId, machine) => rpc.call('apps.versions', { appId, projectId, ...on(machine) }),
      restoreVersion: (appId, projectId, id, machine) => rpc.call('apps.restoreVersion', { appId, projectId, id, ...on(machine) }),
    },
    projects: new WebProjectPort(rpc),
    system: new WebSystemPort(),
    search: {
      messages: (query, limit) => rpc.call('messages.search', { query, limit }),
    },
    rules: {
      list: () => rpc.call('approvals.rules', {}),
      remove: (id) => done(rpc.call('approvals.deleteRule', { id })),
    },
    mail: {
      inbox: (before) => rpc.call('mail.inbox', before === undefined ? {} : { before }),
      read: (id) => rpc.call('mail.read', { id }),
      peek: (id) => rpc.call('mail.peek', { id }),
      answer: (id, text, choice) => rpc.call('mail.answer', { id, text, ...(choice !== undefined ? { choice } : {}) }),
      done: (id) => done(rpc.call('mail.done', { id })),
    },
    trash: {
      list: () => rpc.call('trash.list', {}),
      read: (sessionId, limit, beforeSeq) => rpc.call('trash.read', { sessionId, limit, beforeSeq }),
      purge: (sessionId) => done(rpc.call('trash.purge', { sessionId })),
      empty: () => rpc.call('trash.empty', {}),
      readRun: (runId, limit, beforeSeq, machine) => rpc.call('trash.readRun', { runId, limit, beforeSeq, ...(machine ? { machine } : {}) }),
      purgeRuns: (runIds, machine) => rpc.call('trash.purgeRuns', { runIds, ...(machine ? { machine } : {}) }),
      subagentUsage: () => rpc.call('subagents.usage', {}),
      trashSubagentSteps: (sessionId) => rpc.call('subagents.trash', { sessionId }),
      restoreSubagentSteps: (sessionId) => done(rpc.call('trash.restoreSubagentSteps', { sessionId })),
      purgeSubagentSteps: (sessionId, upTo) => done(rpc.call('trash.purgeSubagentSteps', { sessionId, upTo })),
    },
    fs: {
      search: (projectId, query, limit) => rpc.call('files.search', { projectId, query, limit }),
      listDir: (projectId, path) => rpc.call('fs.listDir', { projectId, path }),
      watch: (projectId, paths) => rpc.call('fs.watch', { projectId, paths }),
      readFile: (projectId, path, sessionId) => rpc.call('fs.readFile', { projectId, path, ...(sessionId ? { sessionId } : {}) }),
      exists: (projectId, paths, sessionId) => rpc.call('fs.exists', { projectId, paths, ...(sessionId ? { sessionId } : {}) }),
      resolve: (projectId, path, sessionId) => rpc.call('fs.resolve', { projectId, path, ...(sessionId ? { sessionId } : {}) }),
      move: (projectId, from, toDir) => rpc.call('fs.move', { projectId, from, toDir }),
      importFile: (projectId, toDir, name, dataBase64) =>
        rpc.call('fs.importFile', { projectId, toDir, name, dataBase64 }),
      trash: async (projectId, path) => {
        if (!opts.nativeFiles) return { supported: false, reason: NO_DESKTOP_TRASH }
        const { path: abs } = await rpc.call('fs.resolve', { projectId, path, purpose: 'trash' })
        await opts.nativeFiles.trash(abs)
        return { supported: true }
      },
      trashProjectFolder: async (projectId) => {
        if (!opts.nativeFiles) return { supported: false, reason: NO_DESKTOP_TRASH }
        const { path: abs } = await rpc.call('fs.resolve', { projectId, path: '.', purpose: 'project' })
        await opts.nativeFiles.trash(abs)
        return { supported: true }
      },
      reveal: async (projectId, path, sessionId) => {
        if (!opts.nativeFiles) return { supported: false, reason: NO_DESKTOP_REVEAL }
        const { path: abs } = await rpc.call('fs.resolve', { projectId, path, purpose: 'reveal', ...(sessionId ? { sessionId } : {}) })
        await opts.nativeFiles.reveal(abs)
        return { supported: true }
      },
      revealMessageImage: async (file) => {
        if (!opts.nativeFiles) return { supported: false, reason: NO_DESKTOP_REVEAL }
        await opts.nativeFiles.reveal(file)
        return { supported: true }
      },
      revealMessageFile: async (sessionId, path) => {
        if (!opts.nativeFiles) return { supported: false, reason: NO_DESKTOP_REVEAL }
        const res = await rpc.call('messages.resolveFile', { sessionId, path })
        if (!res.ok) throw new Error(res.message)
        await opts.nativeFiles.reveal(res.file)
        return { supported: true }
      },
    },
    git: {
      status: (projectId) => rpc.call('git.status', { projectId }),
      diff: (projectId, path, staged) => rpc.call('git.diff', { projectId, path, staged }),
      log: (projectId, limit) => rpc.call('git.log', { projectId, limit }),
      commitDetail: (projectId, sha) => rpc.call('git.commitDetail', { projectId, sha }),
      branches: (projectId) => rpc.call('git.branches', { projectId }),
      ignoredEntries: (projectId) => rpc.call('git.ignoredEntries', { projectId }),
      checkout: (projectId, branch, dryRun) => rpc.call('git.checkout', { projectId, branch, dryRun }),
      stage: (projectId, paths, unstage) => done(rpc.call('git.stage', { projectId, paths, unstage })),
      commit: (projectId, message) => rpc.call('git.commit', { projectId, message }),
      push: (projectId) => rpc.call('git.push', { projectId }),
      cancel: (projectId) => rpc.call('git.cancel', { projectId }),
    },
    terminal: {
      list: async (projectId) =>
        (await rpc.call('terminal.list', { projectId })).terminals,
      create: (projectId, cols, rows) => rpc.call('terminal.create', { projectId, cols, rows }),
      close: (terminalId) => done(rpc.call('terminal.close', { terminalId })),
      input: (terminalId, data) => done(rpc.call('terminal.input', { terminalId, data })),
      resize: (terminalId, cols, rows) => done(rpc.call('terminal.resize', { terminalId, cols, rows })),
      restart: (terminalId, cols, rows) => rpc.call('terminal.restart', { terminalId, cols, rows }),
      onOutput: (h) => rpc.onTerminalOutput(h),
      onExit: (h) => rpc.onTerminalExit(h),
    },
    commands: {
      run: (projectId, command, cols, rows) => rpc.call('commands.run', { projectId, command, cols, rows }),
      stop: (projectId, command) => done(rpc.call('commands.stop', { projectId, command })),
      state: async (projectId) => (await rpc.call('commands.state', { projectId })).runs,
      log: async (projectId, command) => (await rpc.call('commands.log', { projectId, command })).run,
      resize: (projectId, command, cols, rows) => done(rpc.call('commands.resize', { projectId, command, cols, rows })),
    },
    processes: {
      strays: () => rpc.call('processes.strays', {}),
      stop: (pids) => rpc.call('processes.stop', { pids }),
    },
    machines: {
      list: () => rpc.call('machines.list', {}),
      add: (spec) => rpc.call('machines.add', spec),
      sshHosts: () => rpc.call('machines.sshHosts', {}),
      probe: (sshTarget) => rpc.call('machines.probe', { sshTarget }),
      remove: (machineId) => done(rpc.call('machines.remove', { machineId })),
      reconnect: (machineId) => rpc.call('machines.reconnect', { machineId }),
      disconnect: (machineId) => rpc.call('machines.disconnect', { machineId }),
      revokeCredential: (machineId, credentialId) => rpc.call('machines.revokeCredential', { machineId, credentialId }),
      setAutoReconnect: (machineId, autoReconnect) => rpc.call('machines.setAutoReconnect', { machineId, autoReconnect }),
      acceptVersions: (machineId) => rpc.call('machines.acceptVersions', { machineId }),
      install: (machineId) => rpc.call('machines.install', { machineId }),
      update: (machineId, opts) => rpc.call('machines.update', opts?.when ? { machineId, when: opts.when } : { machineId }),
      cancelUpdate: (machineId) => rpc.call('machines.cancelUpdate', { machineId }),
      rollback: (machineId) => rpc.call('machines.rollback', { machineId }),
      uninstall: (machineId) => rpc.call('machines.uninstall', { machineId }),
      autostart: (machineId, on) => rpc.call('machines.autostart', on === undefined ? { machineId } : { machineId, on }),
      activity: async (machineId) => (await rpc.call('machines.activity', { machineId })).activity,
      hubAuto: async (machineId, allowed) => (await rpc.call('machines.hubAuto', { machineId, ...(allowed === undefined ? {} : { allowed }) })).state,
    },
    workspace: {
      save: (snapshot) => done(rpc.call('workspace.save', { layout: snapshot })),
      async load() {
        return await rpc.call('workspace.load', {})
      },
    },
    reports: {
      list: () => rpc.call('reports.list', {}),
      resolve: (sessionId, path) => rpc.call('reports.resolve', { sessionId, path }),
      frame: (id, o) => rpc.call('reports.frame', { id, hostOrigin: o.hostOrigin, ...(o.capture ? { capture: true } : {}), ...(o.machine ? { machine: o.machine } : {}) }),
      preview: async (id, machine) => (await rpc.call('reports.preview', { id, ...(machine ? { machine } : {}) })).png,
      savePreview: async (id, modifiedAt, png, machine) => (await rpc.call('reports.savePreview', { id, modifiedAt, png, ...(machine ? { machine } : {}) })).saved,
      remove: async (id) => {
        if (!opts.nativeFiles) return { supported: false, reason: NO_DESKTOP_TRASH }
        const { path } = await rpc.call('reports.folder', { id })
        await opts.nativeFiles.trash(path)
        return { supported: true }
      },
      openInBrowser: async (id) => {
        if (!opts.nativeFiles?.openReport) return { supported: false, reason: NO_DESKTOP_OPEN }
        const { path } = await rpc.call('reports.folder', { id })
        await opts.nativeFiles.openReport(path)
        return { supported: true }
      },
    },
    themes: {
      list: () => rpc.call('themes.list', {}),
      save: (id, content) => rpc.call('themes.save', { id, content }),
      importFile: (path) => rpc.call('themes.import', { path }),
      remove: async (id) => {
        if (!opts.nativeFiles) return { supported: false, reason: NO_DESKTOP_TRASH }
        const { path } = await rpc.call('themes.resolve', { id })
        await opts.nativeFiles.trash(path)
        return { supported: true }
      },
      reveal: async (id) => {
        if (!opts.nativeFiles) return { supported: false, reason: NO_DESKTOP_REVEAL }
        const { path } = await rpc.call('themes.resolve', { id })
        await opts.nativeFiles.reveal(path)
        return { supported: true }
      },
    },
    prefs: {
      load: () => rpc.call('prefs.get', {}),
      save: (patch) => rpc.call('prefs.set', { patch }),
    },
    updates: {
      status: (force = false) => rpc.call('updates.status', { force }),
      setAuto: (enabled) => rpc.call('updates.setAuto', { enabled }),
      setAutoApply: (enabled) => rpc.call('updates.setAutoApply', { enabled }),
      apply: () => rpc.call('updates.apply', {}),
      answerApply: (a) => rpc.call('updates.answerApply', a),
      reportApply: async (r) => void (await rpc.call('updates.reportApply', r)),
    },
    diagnostics: {
      reportCrash: (r) => rpc.call('ui.reportCrash', r).then(() => undefined),
      reportMemory: (counts) => rpc.call('ui.reportMemory', counts ? { counts } : {}).then(
        (r) => ({ on: r.on }),
        () => ({ on: false }),
      ),
      listeners: () => rpc.listenerCounts(),
    },
    requests: {
      list: () => rpc.call('requests.list', {}),
      answer: (requestId, decision) => rpc.call('requests.answer', { requestId, decision }),
      devTabs: () => rpc.call('host.devTabs', {}),
      revokeDevTab: async (id) => {
        await rpc.call('host.revokeDevTab', { id })
      },
    },
    capabilities: defaultCapabilities(opts.capabilities),
    async dispose() {
      unsubscribeEndpoint?.()
      rpc.close()
    },
  }
}

export { RpcClient }
