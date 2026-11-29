import { isAssistantKind, type SessionInfo } from '@cc/protocol'
import { isAssistantChild } from './assistant-home.js'
import type { OwnView } from './assistant-seat.js'
import type { MailToolArgs } from '../mail/tool.js'
import type { Reads } from '../mail/session-refs.js'
import type { CentraluTools } from '../adapters/contract.js'
import type { ToolProfile } from '../apps/contract.js'
import type { AskProjectFlow } from './ask-project-flow.js'
import type { DelegationFlow, DelegationHost } from './delegation-flow.js'
import type { AgentStartFlow } from './start-agent-flow.js'
import type { SessionAppWiring } from './session-app-wiring.js'
import { toolBundleFor, toolProfileFor, type ToolProfileFacts } from './tool-profiles.js'
import { profileAllows, seatHas } from './tool-seats.js'
import type { UpdatesAsked } from './updates-asked.js'
import type { SelfCompaction } from './self-compaction.js'

/** A seat's read rule (`CentraluTools.readsAs`) as the ids it reads: what its names and its mail look among */
const readsOf =
  (view: CentraluTools): Reads =>
  (id) =>
    (view.readsAs?.(id) ?? null) !== null

/**
 * What a session's tool choice reaches of the session manager (#428), typed as the manager declares each member. The
 * manager builds it with getters for its fields (`SessionManager.parts`), so each is read when used, never kept.
 */
export type SessionToolsHost = Pick<DelegationHost, 'builderRefOf' | 'meta' | 'store'> & {
  /** The tools given to an Assistant (FR-11), built over the manager (assistant-seat.ts) */
  centraluToolsFor: (assistantId: string, scopeIds?: string[], own?: OwnView, hubView?: boolean) => CentraluTools
  updateCentraluAsked: UpdatesAsked['updateCentraluAsked']
  askProject: AskProjectFlow['askProject']
  startAgent: AgentStartFlow['startAgent']
  agentSession: DelegationFlow['agentSession']
  readonly delegationFlow: Pick<DelegationFlow, 'listAgents'>
  readonly apps: Pick<SessionAppWiring, 'requireAppAccess' | 'appsHub'>
  /** The `mail` tool of a session (#1347): the mailbox answers, or says it is not there */
  mailTool: (sessionId: string, args: MailToolArgs, signal?: AbortSignal) => Promise<{ text: string; isError?: boolean }>
  /** The session a tool's argument names (`MailHooks.session`), among those `reads` allows when given; without a mailbox, the argument as it is */
  sessionRef: (sessionId: string, text: string, reads?: (id: string) => boolean) => { ok: true; id: string } | { ok: false; error: string }
  /** The `compact_self` tool of a session (#1451) */
  readonly selfCompaction: Pick<SelfCompaction, 'request'>
}

/**
 * The tools a session receives (#69, #320, #428): its profile by the rule in tool-profiles.ts, the bundle that goes
 * with it, and the reader's light set over its own project. Moved out of the session manager as it was; what it
 * reaches of the manager is `SessionToolsHost`.
 */
export class SessionTools {
  constructor(private readonly host: SessionToolsHost) {}

  /**
   * What the profile rule (tool-profiles.ts) reads about this session: its row, and whether its app's builder slot points
   * at it (looked up unless the caller just wrote it).
   */
  private profileFacts(
    m: Pick<SessionInfo, 'id' | 'kind' | 'projectId' | 'appId' | 'askedBy'>,
    builder: boolean = this.host.builderRefOf(m) !== null,
    cwd?: string,
  ): ToolProfileFacts {
    return { kind: m.kind, projectId: m.projectId, appId: m.appId ?? null, builder, assistantChild: this.assistantChild(m, cwd) }
  }

  /**
   * `isAssistantChild` over this host's rows: the Assistant is told by its row's kind, the folder by the stored one, or by `cwd` from a
   * caller that is making the session and has not stored it yet
   */
  assistantChild(m: Pick<SessionInfo, 'id' | 'projectId' | 'askedBy'>, cwd?: string): boolean {
    return isAssistantChild(
      { projectId: m.projectId, askedBy: m.askedBy ?? null, cwd: () => cwd ?? this.host.store.sessions.sessionCwd(m.id) },
      (id) => isAssistantKind(this.host.meta.get(id)?.kind),
    )
  }

  /**
   * The tool bundle this session receives (#69). null means no tools. The rule is `toolProfileFor`
   * (tool-profiles.ts); creation and every wake hand the adapter the same answer, and the bridge asks
   * here on every call.
   */
  toolProfileOf(sessionId: string): ToolProfile | null {
    const m = this.host.meta.get(sessionId)
    return m ? this.toolChoice(m).profile : null
  }

  /**
   * The one place a session's tools are chosen (#428): its profile by `toolProfileFor`, and the bundle that goes with
   * it, for creation, every wake, every bridge call and `toolProfileOf`. `builder` is passed by a caller that has just
   * read or written the app's builder slot, and looked up otherwise. The bundle is built only when `tools` is called,
   * where the adapter's options are put together. `cwd`: the folder of a session being made, not stored yet.
   */
  toolChoice(
    m: Pick<SessionInfo, 'id' | 'kind' | 'projectId' | 'appId' | 'scopeSessionIds' | 'askedBy'>,
    builder?: boolean,
    cwd?: string,
  ): { profile: ToolProfile | null; tools: () => CentraluTools | undefined } {
    const profile = toolProfileFor(this.profileFacts(m, builder, cwd))
    return { profile, tools: () => this.toolBundleOf(m.id, profile, m) }
  }

  /**
   * The object behind a profile's bundle: the full set, a coordinator's scope, or the reader's view of its own project; with
   * the session's own apps in every one (#2231: every profile has apps under decision 4, and reaches them through `app`)
   */
  private toolBundleOf(sessionId: string, profile: ToolProfile | null, m: Pick<SessionInfo, 'scopeSessionIds'>): CentraluTools | undefined {
    const bundle = toolBundleFor(profile, m.scopeSessionIds, {
      assistant: () => this.centraluToolsFor(sessionId),
      scoped: (ids) => this.withinView(sessionId, this.host.centraluToolsFor(sessionId, ids)),
      reader: () => this.readerToolsFor(sessionId),
      helper: () => this.helperToolsFor(sessionId),
    })
    if (!bundle) return undefined
    // The live handle's attachment, read at each call: a session with no live agent makes no call
    const hub = () => this.host.apps.appsHub
    return { ...bundle, apps: () => hub()?.liveFor(sessionId) ?? null }
  }

  /**
   * The Assistant's set, with the root apps it attaches on demand (#1205): `find_apps`, `attach_app` and
   * `detach_app`, which it runs as commands. AppAccess holds it to the user folder's and trusted projects' root apps.
   */
  private centraluToolsFor(sessionId: string): CentraluTools {
    return {
      ...this.host.centraluToolsFor(sessionId),
      ...this.appAndMailTools(sessionId),
      session: (text) => this.host.sessionRef(sessionId, text),
    }
  }

  /**
   * A seat narrower than the host's with its `session`: a name or id is looked for only among what its read rule lets it read (#2594), so one
   * out of view answers as no session at all, with no id, state or list of its own. Only the Assistant's seat looks among every session
   */
  private withinView(sessionId: string, view: CentraluTools): CentraluTools {
    return { ...view, session: (text) => this.host.sessionRef(sessionId, text, readsOf(view)) }
  }

  /**
   * A profile that directs other sessions — every profile but the reader set's. The reader (#320) and the helper (#2577)
   * cannot send, so for provenance (#90) each session is still an ordinary worker.
   */
  directs(sessionId: string): boolean {
    const p = this.toolProfileOf(sessionId)
    return p !== null && !seatHas(p, 'readerSet')
  }

  /** Whether a refusal may name what an archived or handed-off id was to this session's seat (`CentraluTools.knowsArchived`) */
  knowsArchived(sessionId: string, id: string): boolean {
    const m = this.host.meta.get(sessionId)
    return !!m && (this.toolChoice(m).tools()?.knowsArchived?.(id) ?? false)
  }

  /**
   * What mail looks among for a seat its own says is an untrusted reader (`CentraluTools.untrustedReader`, #2601): its `find` and a name it writes
   * reach only what read_session reads, so text planted there cannot list every session through mail. null for every other seat: its mail looks
   * everywhere. The seat's tools are built once here, for the one mail call that asks; its rule is still read live
   */
  mailLooksWithin(sessionId: string): Reads | null {
    const m = this.host.meta.get(sessionId)
    const view = m ? this.toolChoice(m).tools() : undefined
    return view?.untrustedReader?.() ? readsOf(view) : null
  }

  /**
   * Whether `readerId` can read `targetId` with read_session, this host's session or a linked machine's (`m1.<id>`), and whether its lines are marked
   * untrusted; null when it cannot: its profile has the tool and its seat's read rule lets it (`CentraluTools.readsAs`). What a stop notice may quote
   * of a stopped session to it and what a read report shows of a last response (security-boundaries/inter-agent-content.md): nothing it could not read anyway
   */
  readsSession(readerId: string, targetId: string): { untrusted: boolean } | null {
    const m = this.host.meta.get(readerId)
    if (!m) return null
    const { profile, tools } = this.toolChoice(m)
    // A seat served `sessions` (exp/skill-sessions) reads through its read action
    const reads = profile !== null && (profileAllows(profile, 'read_session') || profileAllows(profile, 'sessions'))
    return reads ? (tools()?.readsAs?.(targetId) ?? null) : null
  }

  /**
   * The light set an ordinary session gets (#320): other sessions, read-only — every project's and the linked
   * machines' from a trusted project, its own project's from an untrusted one (#984).
   *
   * Only the three readers are taken from the reader view; everything that acts is a refusal
   * here, not just a name the profile leaves out. profileAllows already stops both exposure and the
   * bridge's calls, but a read-only seat should not be holding a working sendToSession behind one
   * check — the object itself cannot act.
   */
  private readerToolsFor(sessionId: string): CentraluTools {
    const view = this.host.centraluToolsFor(sessionId, undefined, true)
    const error = 'This session can only read other sessions'
    const refuse = async () => ({ ok: false, error })
    return this.withinView(sessionId, {
      updateCentralu: async (action, signal) => this.host.updateCentraluAsked(sessionId, action, signal),
      readsAs: (id) => view.readsAs?.(id) ?? null,
      knowsArchived: (id) => view.knowsArchived?.(id) ?? false,
      untrustedReader: () => view.untrustedReader?.() ?? false,
      listSessions: async (opts) => view.listSessions(opts),
      readSession: async (...a) => view.readSession(...a),
      recall: async (...a) => view.recall(...a),
      // The one reach outside its project (#371 part B) — behind the person's consent for the pair, inside askProject
      askProject: async (opts, signal) => this.host.askProject(sessionId, opts, signal),
      // Other agents in its own project (#561) — behind the person's consent, never above this session's preset
      startAgent: async (opts, signal) => this.host.startAgent(sessionId, opts, signal),
      agentSession: async (opts, signal) => this.host.agentSession(sessionId, opts, signal),
      listAgents: async () => ({ ok: true, agents: await this.host.delegationFlow.listAgents(sessionId) }),
      // An ordinary session answers through agent_session (#676)
      answerQuestion: async () => ({ ok: false, error: 'Answer it with agent_session, action "answer"' }),
      sendToSession: refuse,
      createSession: refuse,
      updateSessionSettings: refuse,
      proposeMcpServer: refuse,
      proposeSkill: refuse,
      createProject: async () => ({ ok: false as const, error }),
      checkApp: async () => ({ ok: false, text: error }),
      createApp: refuse,
      ...this.appAndMailTools(sessionId),
    })
  }

  /**
   * The Assistant's child's set (#2577): the reader's read tools over its own folder (`OwnView`), mail and compact_self. As the reader's,
   * the object refuses everything else itself, not only `profileAllows`: a seat that only reads holds nothing that acts
   */
  private helperToolsFor(sessionId: string): CentraluTools {
    const view = this.host.centraluToolsFor(sessionId, undefined, 'folder')
    const error = "This session can only read the sessions in its own folder, and write to the Assistant that started it and to the person"
    const refuse = async () => ({ ok: false as const, error })
    const { mail, compactSelf } = this.appAndMailTools(sessionId)
    return this.withinView(sessionId, {
      readsAs: (id) => view.readsAs?.(id) ?? null,
      knowsArchived: (id) => view.knowsArchived?.(id) ?? false,
      listSessions: async (opts) => view.listSessions(opts),
      readSession: async (...a) => view.readSession(...a),
      recall: async (...a) => view.recall(...a),
      askProject: refuse,
      startAgent: refuse,
      agentSession: refuse,
      listAgents: refuse,
      answerQuestion: refuse,
      sendToSession: refuse,
      createSession: refuse,
      updateSessionSettings: refuse,
      proposeMcpServer: refuse,
      proposeSkill: refuse,
      createProject: refuse,
      checkApp: async () => ({ ok: false, text: error }),
      createApp: refuse,
      findApps: refuse,
      attachApp: refuse,
      detachApp: refuse,
      mail,
      compactSelf,
    })
  }

  /**
   * What both seats share: another project's apps on demand (#371 part A, #1205), the one thing the reader seat may change and only
   * for itself; the mailbox (#1347), whose tool runs as a command; and `compact_self` (#1451)
   */
  private appAndMailTools(sessionId: string): Pick<CentraluTools, 'findApps' | 'attachApp' | 'detachApp' | 'mail' | 'compactSelf'> {
    return {
      findApps: async (query) => {
        const access = this.host.apps.requireAppAccess()
        // A linked machine's apps are asked for first (#1938): the list names them, and one that could not be asked is said
        const away = await access.refreshLinked(sessionId)
        const r = access.find(sessionId, query)
        return r.ok && away.length ? { ...r, away } : r
      },
      attachApp: async (app) => this.host.apps.requireAppAccess().attach(sessionId, app),
      detachApp: async (app) => this.host.apps.requireAppAccess().detach(sessionId, app),
      mail: (args, signal) => this.host.mailTool(sessionId, args, signal),
      compactSelf: (focus, then) => this.host.selfCompaction.request(sessionId, focus, then),
    }
  }
}
