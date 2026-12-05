import { assistantHome } from './assistant-home.js'
import type { SessionAppsHub } from './session-apps.js'
import type { TrashFlow } from './trash-flow.js'
import { isAppAgent } from './session-facts.js'
import type { AgentRunRequest, AgentRunResult, AppCheckReport, AppRef, HostCapability } from '../apps/external/runtime.js'
import { lowestPreset } from './start-agent.js'
import type { CreateSessionParams, ExternalAppInfo, PermissionPreset, ProjectInfo, SessionInfo, ToolName } from '@cc/protocol'
import { appKeyOf, BUILDER_DEMANDS, noSuchAppText, sameApp, errorMessage } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import type { Store } from '../dev-services/store.js'
import { inTurn } from '../idle.js'
import {
  gitSummary,
  gitStatusFiles,
  type GitFileStatus,
  type GitSummary,
} from '../dev-services/git.js'
import { parseJson } from '../dev-services/store/json.js'
import { isInside } from '../dev-services/path-guard.js'
import { asObj } from '../json-value.js'
import { rpcError } from '../rpc-error.js'
import { bodyRefusal } from '../mail/rules.js'
import { MailRefused } from '../mail/port.js'
import { realOs } from '../os/real.js'

/** Key for the builder-session directory (APP_BUILDERS_KEY) — an app is identified by (project, id) */
const builderKey = (ref: AppRef): string => appKeyOf(ref)

/**
 * One builder session per app (M4 C-2): `<projectId | _user>/<appId>` -> session id, a single JSON field in app_settings. It
 * has no column on the session row: a session's `appId` stands for "the session this app owns", which also exists beyond
 * builder sessions (D-1's agent session called by the app uses the same column). "That app's builder session" is a relation the
 * app side points at, and if the pointed-to session is deleted it may quietly go stale (`builderOf` checks the session). There
 * is no schema to migrate either.
 */
const APP_BUILDERS_KEY = 'apps.builders'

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
  createSession: (params: Omit<CreateSessionParams, "projectId" | "tool"> & { projectId: string | null; tool: ToolName | null; kind?: Exclude<SessionInfo["kind"], "coordinator">; roleAppend?: string; appId?: string | null; builderOf?: AppRef; askedBy?: string; forkedFrom?: string; lsp?: boolean; }) => Promise<SessionInfo>
  defaultToolFor: (projectId: string | null) => ToolName | null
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
 * The sessions an external app owns (#428): its builder session and the slot that names it (M4 C-1b, C-3), the check it runs,
 * the sessions it starts with a task mail (M4 D-1, design §7), and the host data it reads. What it reaches of the manager is
 * `AppSessionsHost`.
 */
export class AppSessions {
  constructor(private readonly host: AppSessionsHost) {}

  /**
   * Creates a new app (M4 C-1b), the one path both `apps.create` and the Assistant's `create_app` go through. With a project:
   * an app inside it, `.centralu/apps/<id>/` (`ExternalApps.createApp`). Without one: a new app project (#1141), a new folder
   * `<parent>/<id>` (`~/Centralu` unless a parent is given, as for a new project) with the template written there, registered
   * as a trusted project whose root is the app; a folder that fails to register is removed again, as it held only the template.
   * Checking the name, trust and whether an id already exists is the runtime's own gate's job (`ExternalApps.createApp`,
   * `writeAppProject`): writing that check a second time here would produce two sets of rules, and whichever one is looser
   * becomes the hole (#93).
   */
  async createApp(params: {
    projectId: string | null
    id: string
    name: string
    description?: string
    tool?: ToolName
    parent?: string
  }): Promise<{ app: ExternalAppInfo; builder: SessionInfo | null; builderError?: string }> {
    const rt = this.host.appsHub?.rt
    if (!rt) throw rpcError('External apps are unavailable — there is nowhere to make an app')
    const app = params.projectId === null ? await this.createAppProject(rt, params) : rt.createApp(params)
    /*
     * Creating an app also stands up its builder session (C-2). Even if that session fails to come up
     * (the tool is missing, or not logged in), **the app still exists** — its folder was already
     * created, and there is no reason to roll that back. The reason is returned alongside it, and
     * `apps.createBuilder` can stand one up later.
     */
    try {
      return { app, builder: await this.createAppBuilder({ projectId: app.projectId, appId: app.appId }, params.tool) }
    } catch (e) {
      return { app, builder: null, builderError: errorMessage(e) }
    }
  }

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

  /** A new app project (#1141): see `createApp` */
  private async createAppProject(
    rt: NonNullable<AppSessionsHost['appsHub']>['rt'],
    params: { id: string; name: string; description?: string; parent?: string },
  ): Promise<ExternalAppInfo> {
    const target = this.host.appProjectTarget(params.id, params.parent)
    rt.writeAppProject(target, params)
    let projectId: string
    try {
      projectId = (await this.host.registerMadeFolder(target.path)).id
    } catch (e) {
      realOs().files.rmSync(target.path, { recursive: true, force: true })
      throw e
    }
    rt.refresh()
    const app = rt.list().find((a) => a.projectId === projectId && a.root === true)
    if (!app) throw rpcError(`The app folder was made and registered, but discovery did not find its app: ${target.path}`)
    return app
  }

  /**
   * That app's builder session (M4 C-2) — null if there is none. "open app X's builder session" asks this.
   *
   * The directory only ever points at a session. If the session it points to has been deleted, it
   * counts as none; and if the session's app slot or project no longer matches this app (a tampered
   * directory), that session is never handed over as this app's — the session row is always the
   * source of truth.
   */
  builderOf(ref: AppRef): SessionInfo | null {
    const id = this.builderMap()[builderKey(ref)]
    const m = id ? this.host.meta.get(id) : undefined
    if (!m || m.appId !== ref.appId || m.projectId !== ref.projectId) return null
    return m
  }

  /**
   * Stands up an app's builder session (M4 C-2); returns the existing one if there is one (one per app). A project app: cwd is
   * **the project root**, as handoff notes, file links and history catch-up all assume it (the plan's C-2) and break with the
   * app's folder as cwd; the role text tells it where the app lives and what its rules are. A user-folder app: cwd is the app's
   * own folder, as there is no project to fall back to (P-6). The caller picks the tool, else the project's default is used
   * (for a user-folder app, the Assistant's own). The session's app slot (`appId`) is set to the app, so it stands under the
   * app in the sidebar. The preset is `auto`, the default every new session gets (owner decision 2026-11-05). No builder is
   * stood up for an app in an untrusted project: that app cannot launch, so there is nothing to test.
   */
  async createAppBuilder(ref: AppRef, tool?: ToolName): Promise<SessionInfo> {
    const existing = this.builderOf(ref)
    if (existing) return existing
    // One being stood up already (#839): a second ask waits on it, never makes another
    const key = builderKey(ref)
    const on = tool ?? this.host.defaultToolFor(ref.projectId)
    const standing = this.buildersStanding.get(key)
    if (standing) {
      // One app has one builder: a second ask on another tool is told which one it is getting, not given it silently
      if (standing.tool !== on) throw rpcError(`This app's builder is already being started on ${standing.tool ?? 'the default tool'}`)
      return standing.p
    }
    const p = this.standUpBuilder(ref, tool).finally(() => {
      if (this.buildersStanding.get(key)?.p === p) this.buildersStanding.delete(key)
    })
    this.buildersStanding.set(key, { p, tool: on })
    return p
  }

  /** Builders being stood up now, by app, with the tool each is on (#839) */
  private readonly buildersStanding = new Map<string, { p: Promise<SessionInfo>; tool: ToolName | null }>()

  private async standUpBuilder(ref: AppRef, tool?: ToolName): Promise<SessionInfo> {
    const rt = this.host.appsHub?.rt
    if (!rt) throw rpcError('External apps are unavailable')
    const app = rt.list().find((a) => sameApp(a, ref))
    if (!app) throw rpcError(noSuchAppText(ref))
    if (!app.trusted) {
      throw rpcError('Centralu does not give a builder to an app in a project it does not trust — trust the project, and the app can start and be tested')
    }
    /*
     * An imported app the person has not enabled yet (E-3) — its builder session works inside that
     * app's folder and receives that app's own tools. An agent is never let touch unverified code
     * first: enabling comes first.
     */
    if (app.status === 'unconfirmed') {
      throw rpcError(`${app.error ?? 'This imported app is not enabled'}. Enable it before starting its builder`)
    }
    let cwd = app.dir
    const fallback = this.host.defaultToolFor(ref.projectId)
    if (ref.projectId !== null) {
      const project = this.host.store.projects.listProjects().find((p) => p.id === ref.projectId)
      if (!project) throw rpcError(`Project not found: ${ref.projectId}`)
      cwd = project.path
    }
    const info = await this.host.createSession({
      projectId: ref.projectId,
      cwd,
      tool: tool ?? fallback,
      // The default a new session gets (owner decision 2026-11-05): a builder exists only in a trusted project or the user folder
      permissionPreset: BUILDER_DEMANDS.permissionPreset,
      appId: ref.appId,
      builderOf: ref,
    })
    // The name is the meaning a person reads for this session — treated as a name a person set, so an
    // auto-name never overwrites it (FR-18)
    this.host.rename(info.id, `${app.name ?? app.appId} · builder`)
    return this.host.meta.get(info.id)!
  }

  /**
   * Is this app's builder session inside a turn right now (M4 C-4) — asked by the runtime to decide
   * whether to reflect a change in the app's folder immediately or wait for the turn to end
   * (`ExternalAppsDeps.builderBusy`). Waiting for an approval also counts as being inside a turn.
   */
  builderBusy(ref: AppRef): boolean {
    const b = this.builderOf(ref)
    return !!b && inTurn(b.state)
  }

  /** The app this session builds — null if this is not a builder session. Takes the session's shape so it can
   * be asked even before it comes up (before it is placed in metadata) */
  builderRefOf(m: Pick<SessionInfo, 'id' | 'appId' | 'projectId'>): AppRef | null {
    if (!m.appId) return null
    const ref: AppRef = { projectId: m.projectId, appId: m.appId }
    return this.builderMap()[builderKey(ref)] === m.id ? ref : null
  }

  /** Which app a builder builds, for `app guide` to open with (tools/app-builder.ts); null for another session, or an app not listed or unreadable */
  buildingAppOf(m: Pick<SessionInfo, 'id' | 'appId' | 'projectId'>): ExternalAppInfo | null {
    const ref = this.builderRefOf(m)
    const app = ref ? this.host.appsHub?.rt?.list().find((a) => sameApp(a, ref)) : undefined
    return app && app.status !== 'invalid' ? app : null
  }

  /**
   * The app `app check` restarts for a session: one it can edit, which is an app in its folder or the one it builds (design
   * §6 "app check"). Without a word, the one it builds or the only one in its folder; otherwise the refusal it reads
   */
  editableApp(m: Pick<SessionInfo, 'id' | 'appId' | 'projectId'>, cwd: string, word?: string): AppRef | { refused: string; notEditable?: true } {
    const all = (this.host.appsHub?.rt?.list() ?? []).filter((a) => !a.machine)
    const mine = this.builderRefOf(m)
    const editable = all.filter((a) => (mine && sameApp(a, mine)) || isInside(cwd, a.dir))
    const given = word?.trim() ?? ''
    const want = given.toLowerCase()
    if (!want) {
      const one = mine ? editable.find((a) => sameApp(a, mine)) : editable.length === 1 ? editable[0] : undefined
      return one ? { projectId: one.projectId, appId: one.appId } : { refused: this.host.appCheckTexts.noAppToCheck }
    }
    const named = (a: ExternalAppInfo) => a.appId.toLowerCase() === want || (a.name ?? '').trim().toLowerCase() === want
    const hit = editable.find(named)
    if (hit) return { projectId: hit.projectId, appId: hit.appId }
    return { refused: this.host.appCheckTexts.notEditable(given), notEditable: true }
  }

  /**
   * Checks an app (M4 C-3) — called by `apps.check` and a builder session's own `check`. The actual verdict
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

  /**
   * The lowest preset among the calls open into an app (`appAgentPreset` over `AppCalls.agentCallers`): what its agent
   * runs under, and, at `safe`, whether the person is asked before the app uses what it declares (#2237,
   * `BrokerHost.asksPerson`). One reading for both, so an agent that would run under `safe` is exactly one that asks first
   */
  callersPreset(callers: AgentRunRequest['callers']): PermissionPreset {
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
     * session's call open, give `auto`; a call whose chain can no longer be followed, or nothing open at all, gives `safe`. Not
     * `safe` always, though the task is not the person's (the app's code wrote it, and data pulled in from outside can be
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
   * as not this app's (`isAppAgent`): its builder, or a session it never started.
   */
  async archiveAppAgent(ref: AppRef, sessionId: string): Promise<{ archived: string } | { refused: string }> {
    const startedByApp = (s: SessionInfo) =>
      s.appId === ref.appId && s.projectId === ref.projectId && isAppAgent({ kind: s.kind, appId: s.appId, builder: this.builderRefOf(s) !== null })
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

  private builderMap(): Record<string, string> {
    return asObj(parseJson(this.host.store.settings.appSetting(APP_BUILDERS_KEY))) as Record<string, string>
  }

  /** Records the builder session an app points at. If `sessionId` is null, this clears it — with `only`
   * given, only if it currently points at that session */
  setBuilder(ref: AppRef, sessionId: string | null, only?: string): void {
    const map = this.builderMap()
    const key = builderKey(ref)
    if (sessionId === null) {
      if (only !== undefined && map[key] !== only) return
      delete map[key]
    } else {
      map[key] = sessionId
    }
    this.host.store.settings.setAppSetting(APP_BUILDERS_KEY, JSON.stringify(map))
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
 * longer be followed, or no open call at all gives `safe`: nothing says who asked.
 */
function appAgentPreset(callers: AgentRunRequest['callers'], presetOf: (sessionId: string) => PermissionPreset | undefined): PermissionPreset {
  if (callers.length === 0) return 'safe'
  return lowestPreset(...callers.map((c): PermissionPreset => (c.kind === 'person' ? 'auto' : c.kind === 'session' ? (presetOf(c.sessionId) ?? 'safe') : 'safe')))
}
