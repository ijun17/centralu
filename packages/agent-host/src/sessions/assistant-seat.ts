import { errorMessage } from '@cc/protocol'
import type { MachineInfo, NormalizedEvent, PermissionPreset, SessionInfo, SettingsApplied, ToolName, UpdateStatus, UsageHistory, UsageHistoryBy } from '@cc/protocol'
import { projectNamed, type ProjectLookupTexts } from './project-lookup.js'
import type { HandoffRefused, HandoffResult, LinkedSessions, CentraluTools } from '../adapters/contract.js'
import type { Store } from '../dev-services/store.js'
import type { ChildOwnership } from './child-ownership.js'
import type { AssistantProposals } from './assistant-proposals.js'
import type { DelegationHost } from './delegation-host.js'
import type { AppSessions } from './app-sessions.js'
import type { ProjectCreation } from './project-creation.js'
import type { MachineAnswer, MachineRequest } from './machine-flow.js'
import type { PreferencesAnswer, PreferencesRequest } from './preferences-flow.js'
import type { TrashAnswer, TrashRequest } from './trash-flow.js'
import type { TrustAnswer, TrustRequest } from './trust-flow.js'
import type { AppUpkeepAnswer, AppUpkeepRequest } from './app-upkeep-flow.js'
import type { HousekeepingAnswer, HousekeepingRequest } from './housekeeping-flow.js'
import { staleSessionHint } from './stale-session-id.js'
import { hinted, readable } from './session-reads.js'

/** The seat's refusals an agent reads, which the MCP module words (`SEAT_TEXTS`, tools/seat-texts.ts) */
export type SeatTexts = {
  /** create_project's or add_project's machine refusal, whole: `nothing` is what was not done */
  noMachineLinked(nothing: 'added' | 'made'): string
  noMachineNamed(named: string, nothing: 'added' | 'made'): string
  ownSettings: string
  noSuchSession(id: string): string
  appMadeHere: string
}

/**
 * What the Centralu tools reach of the session manager (#428): its sessions and store, who owns whose work, and
 * the manager's own operations they call. The manager hands itself over through this (`SessionManager.seat`), so the
 * tools stay one function over a narrow surface rather than a method that sees the whole class.
 */
export type AssistantSeatHost = Pick<ProjectCreation, 'createProjectAsked' | 'askAppProject' | 'createProjectOnMachine' | 'addFolderAsked' | 'addFolderOnMachine'> &
  Pick<AppSessions, 'createApp'> & Pick<DelegationHost, 'projectTrusted' | 'sessionTexts'> & { readonly seatTexts: SeatTexts; readonly projectLookupTexts: ProjectLookupTexts } & {
  /** Read when a tool runs, as every field here: what the manager holds is read now, never a copy kept from before */
  readonly store: Store
  readonly meta: ReadonlyMap<string, SessionInfo>
  readonly children: ChildOwnership
  readonly proposals: Pick<AssistantProposals, 'proposeMcpServer' | 'proposeSkill'>
  /** The links to other machines, once wired (`useLinkedReader`), else null */
  linkedReader(): LinkedSessions | null
  emit(e: NormalizedEvent): void
  updateCentraluAsked(
    sessionId: string,
    action: 'check' | 'install' | 'apply',
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; error?: string; status?: UpdateStatus; relaunched?: { version?: string } }>
  updateSettings(
    sessionId: string,
    s: { model?: string | null; effort?: string | null; verbosity?: string | null; serviceTier?: string | null; permissionPreset?: PermissionPreset },
    by: 'person' | 'assistant',
  ): Promise<SessionInfo & { applied: SettingsApplied }>
  autoBoundaryOpen(sessionId: string, boundary?: string): boolean
  /** The linked machines as `machines.list` answers them (#1220), once wired (`useMachineList`); empty without links */
  machineList(): MachineInfo[]
  /** The machine commands (#1219): `MachineFlow.run`, with the Assistant as the session its cards stand in */
  machineRequest(sessionId: string, req: MachineRequest, signal?: AbortSignal): Promise<MachineAnswer>
  /** The preference commands (#1219): `PreferencesFlow.run`, with the Assistant as the session its card stands in */
  preferencesRequest(sessionId: string, req: PreferencesRequest, signal?: AbortSignal): Promise<PreferencesAnswer>
  /** The session archive commands (#1219): `TrashFlow.run`, with the Assistant as the session its cards stand in */
  trashRequest(sessionId: string, req: TrashRequest, signal?: AbortSignal): Promise<TrashAnswer>
  /** The trust commands (#1219): `TrustFlow.run`, with the Assistant as the session its cards stand in */
  trustRequest(sessionId: string, req: TrustRequest, signal?: AbortSignal): Promise<TrustAnswer>
  /** The app upkeep commands (#1219): `AppUpkeepFlow.run`, with the Assistant as the session its card stands in */
  appUpkeepRequest(sessionId: string, req: AppUpkeepRequest, signal?: AbortSignal): Promise<AppUpkeepAnswer>
  /** The housekeeping and read commands (#1219): `HousekeepingFlow.run`, with the Assistant as the caller */
  housekeepingRequest(sessionId: string, req: HousekeepingRequest): Promise<HousekeepingAnswer>
  /** handoff_session (#694): `HandoffFlow.handoff`, after this seat's own scope checks */
  handoff(
    callerId: string,
    target: SessionInfo,
    opts: { tool?: ToolName; mode?: 'record' | 'agent'; instructions?: string },
    signal?: AbortSignal,
  ): Promise<HandoffResult>
  /** usage_history (§6.2): `SessionManager.usageHistory` */
  usageHistory(p: { from: string; to: string; groupBy: 'day' | 'hour'; by: UsageHistoryBy }): UsageHistory
}

/**
 * The operations the centralu commands run (FR-11), built over the manager for the calling session. Only the Assistant is served
 * centralu (the role table, tools/roles.ts), checked once where every call comes in (tools/runner.ts), so nothing here checks it
 * again. What a session reads of the others is session-reads.ts.
 *
 * **There is no way to reach outside the sessions this app manages.** Since it only ever looks at the manager's own metadata, it never
 * touches someone else's session made from a terminal, or files, or a project directory.
 */
export function centraluToolsFor(host: AssistantSeatHost, assistantId: string): CentraluTools {
  /** The links it reads and acts through, asked when the call runs, as links are wired late */
  const linked = () => host.linkedReader()
  /** The linked machine a create_project or add_project names, null for this computer (none named, or "this computer"), or why neither */
  const machineNamed = (named: string | undefined, nothing: 'added' | 'made'): { reader: LinkedSessions; machine: { id: string; name: string } } | { error: string } | null => {
    if (!named?.trim() || /^this computer$/i.test(named.trim())) return null
    const reader = linked()
    if (!reader) return { error: host.seatTexts.noMachineLinked(nothing) }
    const machine = reader.machineNamed(named)
    return machine ? { reader, machine } : { error: host.seatTexts.noMachineNamed(named, nothing) }
  }
  /** The links, when this id names a linked machine's session */
  const remoteOf = (id: string) => {
    const reader = linked()
    return reader?.machineOf(id) ? reader : null
  }
  const scopeError = (id: string, doing: 'send' | 'act' = 'act') => hinted(host.seatTexts.noSuchSession(id), staleSessionHint(host, id, readable, () => true, doing))

  const tools: CentraluTools = {
    updateCentralu: async (action, signal) => host.updateCentraluAsked(assistantId, action, signal),

    updateSessionSettings: async (sessionId, s) => {
      if (sessionId === assistantId) {
        // Changing its own settings restarts its own process — that would be suicide in the middle of a
        // tool call
        return { ok: false, error: host.seatTexts.ownSettings }
      }
      const remote = remoteOf(sessionId)
      if (remote) {
        // Changed there, through the router, as the window's own call would (#82 phase 4); the trace is the same
        const r = await remote.updateSettings(sessionId, s)
        if (!r.ok) return r
        host.emit({ type: 'settings_changed', sessionId, model: r.info.model, effort: r.info.effort, verbosity: r.info.verbosity, serviceTier: r.info.serviceTier })
        return { ok: true, ...(r.info.applied === 'after_turn' ? { deferred: true } : {}) }
      }
      const target = host.meta.get(sessionId)
      if (!target || !readable(target)) return { ok: false, error: scopeError(sessionId) }
      /*
       * A running turn is never blocked (#164) — applying a change used to mean an immediate
       * restart, which killed an in-progress turn, and that is why `working` was refused
       * (`waiting_approval` was missed). Now that updateSettings defers to the end of the turn, this
       * follows the same rule as the person's own path.
       */
      try {
        /*
         * **A settings change must never happen without a trace** (#30). `updateSettings` broadcasts it, marked as
         * this hand's: the screen toasts it, since to the person's eyes a value changed by a hand other than their
         * own is identical to a value quietly changing on its own.
         */
        const info = await host.updateSettings(sessionId, s, 'assistant')
        return { ok: true, ...(info.applied === 'after_turn' ? { deferred: true } : {}) }
      } catch (e) {
        return { ok: false, error: errorMessage(e) }
      }
    },


    /*
     * Only proposes (propose-not-power). Installing and restarting only happen when the person's
     * approval click drives them through resolveMcpProposal — registering an MCP server is
     * registering arbitrary command execution, so installing it right here would turn a single
     * injected line that came in through a session read into a running process.
     */
    proposeMcpServer: async (spec) => host.proposals.proposeMcpServer(spec),

    // Skill proposal (#71) — the same rule as an MCP proposal: proposing only saves it, and it has no
    // effect until approved
    proposeSkill: async (spec) => host.proposals.proposeSkill(spec),

    // A new project (#515), behind a card in the Assistant's own slot where one is needed (`ProjectCreation.createProjectAsked`)
    createProject: async (spec, signal) => {
      const there = machineNamed(spec.machine, 'made')
      if (there && 'error' in there) return { ok: false, error: there.error }
      if (there) return host.createProjectOnMachine(assistantId, there.reader, there.machine, { name: spec.name, parent: spec.parent, source: spec.source }, signal)
      return host.createProjectAsked(assistantId, { name: spec.name, parent: spec.parent, source: spec.source }, signal)
    },

    /*
     * An existing folder as a project (#1220), made only once the person allows the card this raises in the
     * Assistant's own slot; `machine` is resolved as create_project resolves it.
     */
    addProject: async (spec, signal) => {
      const there = machineNamed(spec.machine, 'added')
      if (there && 'error' in there) return { ok: false, error: there.error }
      if (there) return host.addFolderOnMachine(assistantId, there.reader, there.machine, spec.path, signal)
      return host.addFolderAsked(assistantId, spec.path, signal)
    },

    // The linked machines (#1220): the list Settings shows, read only
    listMachines: () => host.machineList(),

    // Changes to the linked machines (#1219), behind the person's card where they change a machine or this computer's reach
    machine: async (req, signal) => host.machineRequest(assistantId, req, signal),

    // The preferences (#1219), through the window's own calls
    preferences: async (req, signal) => host.preferencesRequest(assistantId, req, signal),

    // The session archive (#1219): deleting for good waits for the person's card
    trash: async (req, signal) => host.trashRequest(assistantId, req, signal),

    // Trust (#1219): widening it waits for the person's card
    trust: async (req, signal) => host.trustRequest(assistantId, req, signal),

    // Housekeeping and reads (#1219): none asks
    housekeeping: async (req) => host.housekeepingRequest(assistantId, req),

    // App upkeep (#1219): removing an app waits for the person's card
    appUpkeep: async (req, signal) => host.appUpkeepRequest(assistantId, req, signal),

    usageHistory: async ({ days, by }) => {
      const now = Date.now()
      return host.usageHistory({ from: new Date(now - days * 24 * 3_600_000).toISOString(), to: new Date(now + 3_600_000).toISOString(), groupBy: 'day', by })
    },
    // A handoff (#694) of a session of this computer in its view. The rest of the rule (which sessions, mid-turn, the person's card) is HandoffFlow's
    handoffSession: async (spec, signal) => {
      const id = spec.sessionId
      // Every refusal is logged with who asked and for which session, as the flow's are (#694 review)
      const refuse = (refused: HandoffRefused) => {
        console.error(`[agent-host] handoff_session by ${assistantId.slice(0, 8)} of ${id.slice(0, 8)} refused: ${JSON.stringify(refused)}`)
        return { ok: false as const, refused }
      }
      if (id === assistantId) return refuse({ why: 'self' })
      if (remoteOf(id)) return refuse({ why: 'remote' })
      const target = host.meta.get(id)
      if (!target || !readable(target)) return refuse({ why: 'unknown', id, hint: staleSessionHint(host, id, readable, () => true, 'act') })
      return host.handoff(assistantId, target, { ...(spec.tool ? { tool: spec.tool } : {}), ...(spec.mode ? { mode: spec.mode } : {}), ...(spec.instructions ? { instructions: spec.instructions } : {}) }, signal)
    },

    // Creates a new app (M4 C-1b) — a project is referenced by name or id (same as create_session). Rules
    // are enforced by the runtime's own gate
    createApp: async (spec, signal) => {
      let projectId: string | null = null
      if (spec.project) {
        // A project of this computer, read as a start reads one; an app is made only here
        const named = await projectNamed(spec.project, host.store.projects.listProjects(), null, host.projectLookupTexts)
        if (!named.ok) return named
        if (!('here' in named)) return { ok: false, error: host.seatTexts.appMadeHere }
        projectId = named.here.id
      } else {
        // Without a project it makes a folder and a project (#1141), asked about as create_project's folder is
        const refused = await host.askAppProject(assistantId, { id: spec.id, ...(spec.parent ? { parent: spec.parent } : {}) }, signal)
        if (refused) return { ok: false, error: refused }
      }
      try {
        const { app, builder, builderError } = await host.createApp({
          projectId,
          id: spec.id,
          name: spec.name,
          description: spec.description,
          tool: spec.tool,
          ...(projectId === null && spec.parent ? { parent: spec.parent } : {}),
        })
        return {
          ok: true,
          appId: app.appId,
          projectId: app.projectId,
          dir: app.dir,
          ...(builder ? { builder: { sessionId: builder.id, name: builder.name } } : {}),
          ...(builderError ? { builderError } : {}),
        }
      } catch (e) {
        return { ok: false, error: errorMessage(e) }
      }
    },
  }
  return tools
}
