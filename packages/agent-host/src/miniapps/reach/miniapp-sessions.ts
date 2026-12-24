import type { SessionMiniappsHub } from './session-miniapps.js'
import { sessionLabel } from '../../kernel/session-ref.js'
import type { AgentRunRequest, AgentRunResult, MiniappCheckReport, MiniappRef } from '../runtime/runtime.js'
import type { CreateSessionParams, PermissionPreset, SessionInfo, ToolName } from '@cc/protocol'
import { lowestPreset, UNKNOWN_PRESET } from '@cc/protocol'
import type { AgentAdapter, DetectResult } from '../../adapters/contract.js'
import type { Store } from '../../dev-services/store.js'
import type { ProjectFiles } from '../../projects/workspace/port.js'
import { NO_EXTERNAL_APPS, rpcError } from '../../kernel/rpc-error.js'
import { MailRefused, type SessionMail } from '../../mail/port.js'
import type { ResourceReader } from '../resources/port.js'
import { editableMiniapp, type EditableMiniapp, type MiniappCheckTexts } from './editable-miniapp.js'
import { miniappReader } from './miniapp-reader.js'

export type MiniappsMail = Pick<SessionMail, 'bodyRefusal'> & { readonly view: Pick<SessionMail['view'], 'appMail' | 'asksPerson'> }

export type MiniappSessionsHost = {
  isAppAgentSession(m: Pick<SessionInfo, 'id' | 'kind' | 'projectId' | 'appId'>): boolean
  labelOf(s: SessionInfo): string
  readonly appCheckTexts: MiniappCheckTexts
  readonly adapters: Map<string, AgentAdapter>
  readonly appsHub: SessionMiniappsHub | null
  detect: (adapter: AgentAdapter) => Promise<DetectResult>
  createSession: (params: Omit<CreateSessionParams, "projectId" | "tool"> & { projectId: string | null; tool: ToolName | null; kind?: Exclude<SessionInfo["kind"], "coordinator">; roleAppend?: string; appId?: string | null; askedBy?: string; lsp?: boolean; }) => Promise<SessionInfo>
  listSessions: () => SessionInfo[]
  readonly archiveTexts: { starredByPerson(label: string): string }
  archive: (sessionId: string) => Promise<{ state: 'done' } | { state: 'refused'; text: string } | { state: 'starred' }>
  readonly meta: ReadonlyMap<string, Readonly<SessionInfo>>
  rename: (sessionId: string, name: string) => void
  readonly store: Store
}

export class MiniappSessions {
  readonly reader: ResourceReader

  constructor(
    private readonly host: MiniappSessionsHost,
    private readonly mail: () => MiniappsMail,
    workspace: ProjectFiles['workspace'],
  ) {
    this.reader = miniappReader({ host, asksPerson: () => mail().view.asksPerson(), workspace })
  }

  editableApp(cwd: string, word?: string): EditableMiniapp {
    return editableMiniapp(this.host.appsHub?.rt?.list() ?? [], cwd, word, this.host.appCheckTexts)
  }

  async checkApp(ref: MiniappRef): Promise<MiniappCheckReport> {
    const rt = this.host.appsHub?.rt
    if (!rt) throw rpcError(NO_EXTERNAL_APPS)
    return rt.check(ref)
  }

  private callersPreset(callers: AgentRunRequest['callers']): PermissionPreset {
    return miniappAgentPreset(callers, (sessionId) => this.host.meta.get(sessionId)?.permissionPreset)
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
    const project = this.host.store.projects.listProjects().find((x) => x.id === req.app.projectId)
    if (!project) throw new Error(`the project of ${req.appName} is gone`)
    const cwd = project.path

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

  async archiveAppAgent(ref: MiniappRef, sessionId: string): Promise<{ archived: string } | { refused: string }> {
    const startedByApp = (s: SessionInfo) =>
      s.appId === ref.appId && s.projectId === ref.projectId && this.host.isAppAgentSession(s)
    const notOurs = { refused: `archive refused: ${JSON.stringify(sessionId)} is not a session this mini app started` }
    const live = this.host.meta.get(sessionId)
    if (!live) {
      const t = this.host.store.trash.trashedSession(sessionId)
      return t && startedByApp({ ...t.session, projectId: t.record.projectId }) ? { archived: 'already archived; nothing changed' } : notOurs
    }
    if (!startedByApp(live)) return notOurs
    const r = await this.host.archive(sessionId)
    if (r.state === 'done') return { archived: 'archived; it stays readable in the session archive' }
    return { refused: `archive refused: ${r.state === 'starred' ? this.host.archiveTexts.starredByPerson(sessionLabel({ id: live.id, name: this.host.labelOf(live) })) : r.text}` }
  }
}

function miniappAgentPreset(callers: AgentRunRequest['callers'], presetOf: (sessionId: string) => PermissionPreset | undefined): PermissionPreset {
  if (callers.length === 0) return UNKNOWN_PRESET
  return lowestPreset(...callers.map((c): PermissionPreset => (c.kind === 'person' ? 'auto' : c.kind === 'session' ? (presetOf(c.sessionId) ?? UNKNOWN_PRESET) : UNKNOWN_PRESET)))
}
