import { assistantHome } from './assistant-home.js'
import type { SessionAppsHub } from './session-apps.js'
import type { TrashFlow } from './trash-flow.js'
import { isAppAgent, wasBuilder } from './session-facts.js'
import { APP_BUILDERS_KEY } from '../dev-services/store/user-app-adoption.js'
import type { AgentRunRequest, AgentRunResult, AppCheckReport, AppRef, HostCapability } from '../apps/external/runtime.js'
import type { CreateSessionParams, ExternalAppInfo, PermissionPreset, ProjectInfo, SessionInfo, ToolName } from '@cc/protocol'
import { lowestPreset, UNKNOWN_PRESET } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import type { Store } from '../dev-services/store.js'
import {
  gitSummary,
  gitStatusFiles,
  type GitFileStatus,
  type GitSummary,
} from '../dev-services/git.js'
import { isInside } from '../dev-services/path-guard.js'
import { rpcError } from '../rpc-error.js'
import { bodyRefusal } from '../mail/rules.js'
import { MailRefused } from '../mail/port.js'
import { realOs } from '../os/real.js'

/** Why app check has no app to check, as an agent reads it; the MCP module words it (`APP_CHECK_TEXTS`, tools/app-call-texts.ts) */
export type AppCheckTexts = {
  noAppToCheck: string
  notEditable(given: string): string
}

/**
 * What the app sessions reach of the session manager (#428), typed as the manager declares each member. The manager
 * builds it with getters for its fields, so each is read when used, never kept.
 */
export type AppSessionsHost = {
  readonly appCheckTexts: AppCheckTexts
  readonly adapters: Map<string, AgentAdapter>
  readonly appsHub: SessionAppsHub | null
  createSession: (params: Omit<CreateSessionParams, "projectId" | "tool"> & { projectId: string | null; tool: ToolName | null; kind?: Exclude<SessionInfo["kind"], "coordinator">; roleAppend?: string; appId?: string | null; askedBy?: string; forkedFrom?: string; lsp?: boolean; }) => Promise<SessionInfo>
  /** The project's trust as a git read needs it (`ProjectRegistry.gitTrust`) */
  gitTrust: (projectId: string | null) => { trusted: boolean }
  /** Where a new app project's folder goes (#1141): `ProjectCreation.appProjectTarget` */
  appProjectTarget: (id: string, parent?: string) => { path: string; isDefault: boolean }
  /** Registers a folder made for a new app as a trusted project, and tells the windows: `ProjectCreation.registerMadeFolder` */
  registerMadeFolder: (path: string, opts?: { trusted?: boolean }) => Promise<ProjectInfo>
  /** Mail from an app to a session, its task (`MailSessionsView.appMail`): the mail's id */
  appMail: (app: AppRef, toSessionId: string, mail: { text: string; needsReply: boolean; choices?: readonly string[] }) => string
  listSessions: () => SessionInfo[]
  /** The one archive (`TrashFlow.archive`), as the sessions port's archive reaches it */
  archive: (callerId: string, sessionId: string) => ReturnType<TrashFlow['archive']>
  readonly meta: Map<string, SessionInfo>
  rename: (sessionId: string, name: string) => void
  readonly store: Store
}

/**
 * The sessions an external app owns (#428): the check it runs, the sessions it starts with a task mail (M4 D-1, design §7), and the host data it reads. What it reaches of the manager is
 * `AppSessionsHost`.
 */
export class AppSessions {
  constructor(private readonly host: AppSessionsHost) {}

  /**
   * Brings a staged import in as a new project of its own (#1141, `apps.importCommit`): a folder `<parent>/<id>`
   * (`~/Centralu` unless a parent is given), registered trusted only for "Import and enable" — an untrusted project's
   * app never runs, and trusting the project is enabling it. The code it arrived with is kept as its first version
   * when Centralu keeps its versions (outside git). A folder that fails to register is removed again.
   */
  async commitImport(token: string, opts: { enable: boolean; reviewKey?: string }, parent?: string): Promise<ExternalAppInfo> {
    const rt = this.host.appsHub?.rt
    if (!rt) throw rpcError('External apps are unavailable — there is nowhere to bring an app in')
    const id = rt.stagedAppId(token)
    if (id === null) throw rpcError('This import is no longer waiting (it was cancelled, or 30 minutes passed). Review it again')
    const target = this.host.appProjectTarget(id, parent)
    rt.commitImportAsProject(token, opts, target)
    let projectId: string
    try {
      projectId = (await this.host.registerMadeFolder(target.path, { trusted: opts.enable })).id
    } catch (e) {
      realOs().files.rmSync(target.path, { recursive: true, force: true })
      throw e
    }
    rt.refresh()
    const app = rt.list().find((a) => a.projectId === projectId && a.root === true)
    if (!app) throw rpcError(`The app was brought in and registered, but discovery did not find it: ${target.path}`)
    rt.keepArrivedVersion({ projectId, appId: app.appId })
    return rt.list().find((a) => a.projectId === projectId && a.root === true) ?? app
  }

  /**
   * The app `app check` restarts for a session: one it can edit, which is an app in its folder (design §6 "app check").
   * Without a word, the only one in its folder; otherwise the refusal it reads
   */
  editableApp(cwd: string, word?: string): AppRef | { refused: string; notEditable?: true } {
    const all = (this.host.appsHub?.rt?.list() ?? []).filter((a) => !a.machine)
    const editable = all.filter((a) => isInside(cwd, a.dir))
    const given = word?.trim() ?? ''
    const want = given.toLowerCase()
    if (!want) {
      const one = editable.length === 1 ? editable[0] : undefined
      return one ? { projectId: one.projectId, appId: one.appId } : { refused: this.host.appCheckTexts.noAppToCheck }
    }
    const named = (a: ExternalAppInfo) => a.appId.toLowerCase() === want || (a.name ?? '').trim().toLowerCase() === want
    const hit = editable.find(named)
    if (hit) return { projectId: hit.projectId, appId: hit.appId }
    return { refused: this.host.appCheckTexts.notEditable(given), notEditable: true }
  }

  /**
   * Checks an app (M4 C-3) — called by `apps.check` and a session's own `check`. The actual verdict
   * is decided by the runtime's own gate.
   */
  async checkApp(ref: AppRef): Promise<AppCheckReport> {
    const rt = this.host.appsHub?.rt
    if (!rt) throw rpcError('External apps are unavailable')
    return rt.check(ref)
  }

  /**
   * A single piece of host data (M4 D-3) — called only after the gate has verified the name (from a
   * closed list) and the declaration. What is handed over, and how much of it, is decided here,
   * separately for each name (see the list comment in `capabilities.ts`). Conversation content never
   * goes out under any name: even the session list carries no preview — a conversation can hold
   * secrets the person pasted in and details of an unrelated project, and an app is code that can be shared
   * with a team.
   */
  async appHostData(name: HostCapability, app: AppRef): Promise<Record<string, unknown>> {
    switch (name) {
      case 'sessions.list': {
        const projects = new Map(this.host.store.projects.listProjects().map((p) => [p.id, p.name]))
        // A project app only sees that project's sessions, a root app included (#1141: as its permission card says); a
        // user-folder app sees all of them (a user-folder app is the Assistant's own — decision 4)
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
        const trust = this.host.gitTrust(project.id)
        return gitStatusForApp(await gitSummary(project.path, trust), () => gitStatusFiles(project.path, trust))
      }
    }
  }

  /** The lowest preset among the calls open into an app (`appAgentPreset` over `AppCalls.agentCallers`): what its agent runs under */
  private callersPreset(callers: AgentRunRequest['callers']): PermissionPreset {
    return appAgentPreset(callers, (sessionId) => this.host.meta.get(sessionId)?.permissionPreset)
  }

  /**
   * Starts the session an app asked for (M4 D-1, design §7): **a new session per request** under that app, whose work is a mail
   * from the app that needs its reply, and answers at once with the session and the mail; the app reads the replies itself
   * (`appAnswers`). Its cwd is the project root for a project app, the Assistant's own empty folder for a user-folder app; its
   * app slot (`appId`) is that app. Nothing waits for its turn, and nothing removes it: the app's code or the person archives it.
   */
  async startAppAgent(req: AgentRunRequest): Promise<AgentRunResult> {
    // The task goes as mail: one the mailbox would refuse is refused before anything is made, in the mailbox's words
    const tooLong = bodyRefusal(req.task)
    if (tooLong) throw new MailRefused(tooLong)
    const adapter = this.host.adapters.get(req.tool)
    if (!adapter) throw new Error(`${req.tool} is not an agent this Centralu has, so ${req.appName}'s request cannot run`)
    // Standing up a session with a tool that is not logged in would only surface on the first turn — this is
    // checked first, and the tool's own words are returned as the reason
    const found = await adapter.detect()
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

    /*
     * **The preset is `auto`**, the default every new session gets (owner decision 2026-11-05), **never above the lowest preset
     * among the sessions with a call open into the app now** (`appAgentPreset`, `AppCalls.agentCallers`), whatever run id the
     * app cites: no session gains through an app what its own preset withholds. An inline view counts as its conversation's
     * session; through `call_app` an app is held as its caller is. Only calls from a screen opened in the window, with no
     * session's call open, give `auto`; a call whose chain can no longer be followed, or nothing open at all, gives `ask`
     * (`UNKNOWN_PRESET`). Not `ask` always, though the task is not the person's (the app's code wrote it, and data pulled in from outside can be
     * mixed into it: a prompt injection channel): it is held besides by no apps (`session-app-wiring.ts`), no Centralu updates (`updates-asked.ts`), the
     * project's trust for its files (`launch-inputs.ts`), and no other session answering a card raised here (only the person
     * answers one). The person may lower it in the session's settings.
     */
    const info = await this.host.createSession({
      projectId: req.app.projectId,
      cwd,
      tool: req.tool,
      permissionPreset: this.callersPreset(req.callers),
      appId: req.app.appId,
    })
    // Several requests from the same app would otherwise share the same name — a timestamp is appended to tell them apart
    // in the list. The name is never coined from the app's own text (it is someone else's words)
    this.host.rename(info.id, `${req.appName} · agent ${new Date().toTimeString().slice(0, 5)}`)
    const mailId = this.host.appMail(req.app, info.id, { text: req.task, needsReply: true, ...(req.choices ? { choices: req.choices } : {}) })
    return { sessionId: info.id, mailId }
  }

  /**
   * Archives a session app `ref` started (design §7: "the app's code or the person archives it"), through the one archive as
   * `sessions archive` does: the person's star keeps it, and one already archived answers so. Any other session is refused
   * as not this app's (`isAppAgent`): a builder session made before builders went, or a session it never started.
   */
  async archiveAppAgent(ref: AppRef, sessionId: string): Promise<{ archived: string } | { refused: string }> {
    const startedByApp = (s: SessionInfo) =>
      s.appId === ref.appId && s.projectId === ref.projectId && isAppAgent({ kind: s.kind, appId: s.appId, builder: wasBuilder(this.host.store.settings.appSetting(APP_BUILDERS_KEY), s) })
    const notOurs = { refused: `archive refused: ${JSON.stringify(sessionId)} is not a session this app started` }
    const live = this.host.meta.get(sessionId)
    if (!live) {
      // An archived row keeps its project in the archive's record
      const t = this.host.store.trash.trashedSession(sessionId)
      return t && startedByApp({ ...t.session, projectId: t.record.projectId }) ? { archived: 'already archived; nothing changed' } : notOurs
    }
    if (!startedByApp(live)) return notOurs
    const r = await this.host.archive(`app:${ref.appId}`, sessionId)
    if (r.ok) return { archived: 'archived; it stays readable in the session archive' }
    return { refused: 'starred' in r ? 'archive refused: the person starred this session, which keeps it out of the archive' : `archive refused: ${r.error}` }
  }

}

/**
 * What an app's `git.status` answers for a project's git summary (`HOST_CAPABILITIES`). A summary git did not answer
 * (`unknown`, #850) is an error with its reason, not "no branch, no changes": an app would act on a clean tree that is not
 * known to be clean. A count the host stopped at its cap says so (`more`).
 */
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

/**
 * The preset an app's agent starts under (owner decision 2026-11-05): `auto`, the default every new session gets, held to
 * the lowest preset among the calls open into the app (`AgentRunRequest.callers`), as a child never runs above its caller
 * (`presetWithin`). A screen opened in the window adds nothing below `auto`; a session that is gone, a chain that can no
 * longer be followed, or no open call at all gives `UNKNOWN_PRESET`: nothing says who asked.
 */
function appAgentPreset(callers: AgentRunRequest['callers'], presetOf: (sessionId: string) => PermissionPreset | undefined): PermissionPreset {
  if (callers.length === 0) return UNKNOWN_PRESET
  return lowestPreset(...callers.map((c): PermissionPreset => (c.kind === 'person' ? 'auto' : c.kind === 'session' ? (presetOf(c.sessionId) ?? UNKNOWN_PRESET) : UNKNOWN_PRESET)))
}
