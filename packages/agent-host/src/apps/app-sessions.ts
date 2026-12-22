import { assistantHome } from '../data-dir.js'
import type { SessionAppsHub } from './session-apps.js'
import { sessionLabel } from '../kernel/session-ref.js'
import type { AgentRunRequest, AgentRunResult, AppCheckReport, AppRef, HostCapability } from './external/runtime.js'
import type { CreateSessionParams, ExternalAppInfo, PermissionPreset, SessionInfo, ToolName } from '@cc/protocol'
import { lowestPreset, UNKNOWN_PRESET } from '@cc/protocol'
import type { AgentAdapter, DetectResult } from '../adapters/contract.js'
import type { Store } from '../dev-services/store.js'
import type { ProjectFiles } from '../projects/workspace/port.js'
import {
  gitSummary,
  gitStatusFiles,
  type GitFileStatus,
  type GitSummary,
} from '../dev-services/git.js'
import { isInside } from '../dev-services/path-guard.js'
import { NO_EXTERNAL_APPS, rpcError } from '../kernel/rpc-error.js'
import { MailRefused, type SessionMail } from '../mail/port.js'

export type AppCheckTexts = {
  noAppToCheck: string
  severalToCheck(appIds: readonly string[]): string
  notEditable(given: string): string
}

export type AppsMail = Pick<SessionMail, 'bodyRefusal'> & { readonly view: Pick<SessionMail['view'], 'appMail'> }

export type AppSessionsHost = {
  isAppAgentSession(m: Pick<SessionInfo, 'id' | 'kind' | 'projectId' | 'appId'>): boolean
  nameOf(sessionId: string): string
  readonly appCheckTexts: AppCheckTexts
  readonly adapters: Map<string, AgentAdapter>
  readonly appsHub: SessionAppsHub | null
  detect: (adapter: AgentAdapter) => Promise<DetectResult>
  createSession: (params: Omit<CreateSessionParams, "projectId" | "tool"> & { projectId: string | null; tool: ToolName | null; kind?: Exclude<SessionInfo["kind"], "coordinator">; roleAppend?: string; appId?: string | null; askedBy?: string; lsp?: boolean; }) => Promise<SessionInfo>
  listSessions: () => SessionInfo[]
  readonly archiveTexts: { starredByPerson(label: string): string }
  archive: (callerId: string, sessionId: string) => Promise<{ state: 'done' } | { state: 'refused'; text: string } | { state: 'starred' }>
  readonly meta: ReadonlyMap<string, Readonly<SessionInfo>>
  rename: (sessionId: string, name: string) => void
  readonly store: Store
}

export class AppSessions {
  constructor(
    private readonly host: AppSessionsHost,
    private readonly mail: () => AppsMail,
    private readonly workspace: ProjectFiles['workspace'],
  ) {}

  editableApp(cwd: string, word?: string): AppRef | { refused: string; notEditable?: true } {
    const all = (this.host.appsHub?.rt?.list() ?? []).filter((a) => !a.machine)
    const editable = all.filter((a) => isInside(cwd, a.dir))
    const given = word?.trim() ?? ''
    const want = given.toLowerCase()
    if (!want) {
      const [one, ...more] = editable
      if (!one) return { refused: this.host.appCheckTexts.noAppToCheck }
      if (more.length) return { refused: this.host.appCheckTexts.severalToCheck(editable.map((a) => a.appId)) }
      return { projectId: one.projectId, appId: one.appId }
    }
    const named = (a: ExternalAppInfo) => a.appId.toLowerCase() === want || (a.name ?? '').trim().toLowerCase() === want
    const hit = editable.find(named)
    if (hit) return { projectId: hit.projectId, appId: hit.appId }
    return { refused: this.host.appCheckTexts.notEditable(given), notEditable: true }
  }

  async checkApp(ref: AppRef): Promise<AppCheckReport> {
    const rt = this.host.appsHub?.rt
    if (!rt) throw rpcError(NO_EXTERNAL_APPS)
    return rt.check(ref)
  }

  async appHostData(name: HostCapability, app: AppRef): Promise<Record<string, unknown>> {
    switch (name) {
      case 'sessions.list': {
        const projects = new Map(this.host.store.projects.listProjects().map((p) => [p.id, p.name]))
        const sessions = this.host.listSessions()
          .filter((s) => app.projectId === null || s.projectId === app.projectId)
          .map((s) => ({
            id: s.id,
            name: s.name,
            project: s.projectId ? (projects.get(s.projectId) ?? null) : null,
            kind: s.kind,
            tool: s.tool,
            state: s.state,
            live: s.live,
            createdAt: s.createdAt,
            waitingSince: s.waitingSince,
            branch: s.worktree?.branch ?? null,
            appId: s.appId,
          }))
        return { sessions }
      }
      case 'git.status': {
        if (app.projectId === null) {
          throw new Error('git.status needs a project — this app lives in your user folder, so there is no project to read')
        }
        const project = this.host.store.projects.listProjects().find((p) => p.id === app.projectId)
        if (!project) throw new Error('the project of this app is gone')
        const { git } = this.workspace(project.id, project.path)
        return gitStatusForApp(await gitSummary(git), () => gitStatusFiles(git))
      }
    }
  }

  private callersPreset(callers: AgentRunRequest['callers']): PermissionPreset {
    return appAgentPreset(callers, (sessionId) => this.host.meta.get(sessionId)?.permissionPreset)
  }

  async startAppAgent(req: AgentRunRequest): Promise<AgentRunResult> {
    const tooLong = this.mail().bodyRefusal(req.task)
    if (tooLong) throw new MailRefused(tooLong)
    const adapter = this.host.adapters.get(req.tool)
    if (!adapter) throw new Error(`${req.tool} is not an agent this Centralu has, so ${req.appName}'s request cannot run`)
    const found = await this.host.detect(adapter)
    if (!found.installed || !found.loggedIn) {
      throw new Error(`${adapter.descriptor.label} cannot take ${req.appName}'s request: ${found.detail}`)
    }
    let cwd: string
    if (req.app.projectId !== null) {
      const p = this.host.store.projects.listProjects().find((x) => x.id === req.app.projectId)
      if (!p) throw new Error(`the project of ${req.appName} is gone`)
      cwd = p.path
    } else {
      cwd = assistantHome()
    }

    const info = await this.host.createSession({
      projectId: req.app.projectId,
      cwd,
      tool: req.tool,
      permissionPreset: this.callersPreset(req.callers),
      appId: req.app.appId,
    })
    this.host.rename(info.id, `${req.appName} · agent ${new Date().toTimeString().slice(0, 5)}`)
    const mailId = this.mail().view.appMail(req.app, info.id, { text: req.task, needsReply: true, ...(req.choices ? { choices: req.choices } : {}) })
    return { sessionId: info.id, mailId }
  }

  async archiveAppAgent(ref: AppRef, sessionId: string): Promise<{ archived: string } | { refused: string }> {
    const startedByApp = (s: SessionInfo) =>
      s.appId === ref.appId && s.projectId === ref.projectId && this.host.isAppAgentSession(s)
    const notOurs = { refused: `archive refused: ${JSON.stringify(sessionId)} is not a session this app started` }
    const live = this.host.meta.get(sessionId)
    if (!live) {
      const t = this.host.store.trash.trashedSession(sessionId)
      return t && startedByApp({ ...t.session, projectId: t.record.projectId }) ? { archived: 'already archived; nothing changed' } : notOurs
    }
    if (!startedByApp(live)) return notOurs
    const r = await this.host.archive(`app:${ref.appId}`, sessionId)
    if (r.state === 'done') return { archived: 'archived; it stays readable in the session archive' }
    return { refused: `archive refused: ${r.state === 'starred' ? this.host.archiveTexts.starredByPerson(sessionLabel({ id: live.id, name: this.host.nameOf(live.id) })) : r.text}` }
  }

}

export async function gitStatusForApp(
  summary: GitSummary,
  files: () => Promise<GitFileStatus[]>,
): Promise<{ isRepo: boolean; branch: string | null; changedFiles: number; more?: true; files: GitFileStatus[] }> {
  if (summary.denied) throw new Error("Centralu cannot read this project's folder (the system denied access)")
  if (summary.unknown) throw new Error('git did not answer for this project in time — try again')
  if (!summary.isRepo) return { isRepo: false, branch: null, changedFiles: 0, files: [] }
  return {
    isRepo: true,
    branch: summary.branch,
    changedFiles: summary.changedFiles,
    ...(summary.more ? { more: true as const } : {}),
    files: await files(),
  }
}

function appAgentPreset(callers: AgentRunRequest['callers'], presetOf: (sessionId: string) => PermissionPreset | undefined): PermissionPreset {
  if (callers.length === 0) return UNKNOWN_PRESET
  return lowestPreset(...callers.map((c): PermissionPreset => (c.kind === 'person' ? 'auto' : c.kind === 'session' ? (presetOf(c.sessionId) ?? UNKNOWN_PRESET) : UNKNOWN_PRESET)))
}
