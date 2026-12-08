import { sessionReads } from './session-reads.js'
import { InterruptionWatch, type InterruptionWatchHost } from './interruption-watch.js'
import { TurnContinue } from './turn-continue.js'
import { apiAnswers } from './api-answers.js'
import { LaunchRecords, type LaunchRecordsHost } from './launch-records.js'
import { MergeChecks, type MergeChecksHost } from './merge-checks.js'
import { wire as wireMachines, type HostMachines, type MachineFlowHost } from '../machines/index.js'
import { wire as wirePreferences, type HostPreferences, type PreferencesFlowHost, type UiPreferenceStore, type UiPreferenceStoreHost } from '../preferences/index.js'
import { wire as wireProjects, type ProjectCreationHost, type ProjectDeletionHost, type ProjectRegistryHost, type SessionProjects, type TrustFlowHost } from '../projects/index.js'
import type { WindowRpc } from './window-rpc.js'
import { wire as wireUpdates, type HostUpdates, type UpdatesAsked, type UpdatesAskedHost } from '../updates/index.js'
import { SessionAppWiring, type SessionAppWiringHost } from './session-app-wiring.js'
// The MCP module (design §10), plugged in where the sessions module is built: a session's tools over the ports, and the words of a start's facts
import { localApps, type LocalPortsHost } from './local-ports.js'
import { wire as wireRemote, type AcrossHost, type LinkedHostHost, type RemoteAgentsHost, type SessionRemote } from './remote/index.js'
import type { AgentTools, AppsPort, SessionsPort } from './ports.js'
import type { MailPort } from '../mail/port.js'
import { SessionStarts, type SessionStartsHost } from './session-start.js'
import { SessionEvents, type SessionEventsHost } from './session-events.js'
import { wire as wireMail, type MailSessionsHost, type SessionMail } from '../mail/index.js'
import { TurnInputs, type TurnInputsHost } from './turn-inputs.js'
import { SessionProcesses, type SessionProcessesHost } from './session-processes.js'
import { HostTenure, type HostTenureHost } from './host-tenure.js'
import { wire as wireContext, type CompactTexts, type SessionContext } from './context/index.js'
import { ToolRegistry, type ToolRegistryHost } from './tool-registry.js'
import { LaunchInputs, type LaunchInputsHost } from './launch-inputs.js'
import { SessionLayout, type SessionLayoutHost } from './session-layout.js'
import { wire as wireAssistant, type AssistantSeatHost, type AssistantSlotHost, type SeatTexts, type SessionAssistant } from './assistant/index.js'
import { SessionSettings, type SessionSettingsHost } from './session-settings.js'
import { wire as wireUsage, type HostUsage } from '../usage/index.js'
import { worktreesFolder } from '../data-dir.js'
import type {
  MachineInfo,
  NormalizedEvent,
  PresetAction,
  SessionInfo,
  ToolName,
} from '@cc/protocol'
import {
  asksAbout,
  UNKNOWN_PRESET,
  autoCompactOf,
  autoContinueOf,
  withoutToolRecord,
  errorMessage,
} from '@cc/protocol'
import { labelOf } from './transcript-view.js'
import { askChange } from './change-card.js'
import { levelsAllowed } from './levels.js'
import type { AgentAdapter, LinkedSessions, CentraluTools, SessionHandle, SessionReads } from '../adapters/contract.js'
import type { SessionTexts } from './session-texts.js'

import { Store } from '../dev-services/store.js'
import { inTurn } from '../idle.js'
import type { UpdateResumeFolder } from '../updates/port.js'
import type { SystemEnd } from '../lifecycle/system-end.js'
import { rpcError, sessionNotFound } from '../kernel/rpc-error.js'
import { wire as wireHandoff, type HandoffDeps, type SessionHandoff } from './handoff/index.js'
import { wire as wireChildren, type ChildrenDeps, type SessionChildren } from './children/index.js'
import { SessionTable, type SessionCore } from './session-core.js'
import { RestartPolicy, type RestartHost } from './restart-policy.js'
import { wire as wireWorktree, type SessionWorktree, type WorktreeHost } from './worktree/index.js'
import { canonicalPath, isInside } from '../dev-services/path-guard.js'
import { wire as wireCards, type HostCardsHost, type SessionCards } from './cards/index.js'
import { ExternalConversations, type ExternalConversationsHost } from './external-conversations.js'
import { SessionRecord, type SessionRecordHost } from './session-record.js'
import { ToolQueries, type ToolQueriesHost } from './tool-queries.js'
import { wire as wireApps, type AppSessionsHost, type AppUpkeepFlowHost, type HostApps } from '../apps/index.js'
import { wire as wireArchive, type ArchiveDeps, type HousekeepingTexts, type SessionArchive } from './archive/index.js'
import { HOUR_MS, hourFloor } from '../kernel/time-constants.js'


/** What the modules moved out of the manager reach of it (`SessionManager.parts`): every module's host type at once */
/**
 * What the host plugs in where it wires the ports (design §10 "의존 역전 … 호스트가 시작할 때 꽂아 줌"): each module's words, which the MCP
 * module writes (tools/), and the MCP module itself over the ports. The sessions module imports neither
 */
export type ManagerWiring = {
  texts: { parts: Pick<ManagerParts, 'startTexts' | 'remoteTexts' | 'sessionTexts' | 'projectLookupTexts' | 'creationTexts' | 'registryTexts' | 'updatesTexts' | 'mailSessionTexts' | 'localPortsTexts' | 'appCallTexts' | 'attachTexts' | 'appCheckTexts' | 'runStatusSpec' | 'archiveTexts' | 'trustTexts' | 'appUpkeepTexts' | 'preferencesTexts' | 'machineTexts'>; seat: SeatTexts; housekeeping: HousekeepingTexts; compact: CompactTexts }
  tools(parts: ManagerParts, ports: { sessions: SessionsPort; apps: AppsPort }): AgentTools
}

/** What the MCP module reads of the manager besides the hosts above: the mail port its `mail` tool calls, the Assistant's commands */
type ToolsParts = { mailPort: () => MailPort | null; centraluToolsFor: (sessionId: string) => CentraluTools }

export type ManagerParts = ToolsParts & { readonly appsModule: HostApps; readonly machines: HostMachines; readonly preferences: Pick<HostPreferences, 'adoptOpenedSettings'>; readonly updates: Pick<HostUpdates, 'recordUpdateCut' | 'stoppedAtUpdate' | 'UpdateResumeLists'>; readonly usage: Pick<HostUsage, 'historyFor' | 'addRow' | 'tokensOf'> } & HandoffDeps['host'] & HostCardsHost & Pick<SessionCards, 'hostCards'> & WorktreeHost & RestartHost & ArchiveDeps['host'] & AppSessionsHost & ToolQueriesHost &
  SessionRecordHost & ExternalConversationsHost & SessionCore & ChildrenDeps['host'] & RemoteAgentsHost & InterruptionWatchHost & LaunchRecordsHost & MergeChecksHost & ProjectCreationHost & UpdatesAskedHost & UiPreferenceStoreHost & SessionAppWiringHost & LocalPortsHost & AcrossHost & SessionStartsHost & SessionEventsHost & ToolRegistryHost & ProjectRegistryHost & LaunchInputsHost & SessionLayoutHost & AssistantSlotHost & LinkedHostHost & SessionSettingsHost & MailSessionsHost & TurnInputsHost & SessionProcessesHost & HostTenureHost & TrustFlowHost & AppUpkeepFlowHost & MachineFlowHost & PreferencesFlowHost & ProjectDeletionHost

/**
 * Session lifecycle plus persistence. Adapters hold no state (docs/agent-host/adapters/contract.md), so all state
 * tracking and storage happens here.
 */
export class SessionManager {
  /** The sessions this host knows and their live processes (`SessionTable`, the core's) */
  readonly table = new SessionTable()
  private readonly handles = this.table.handles
  /** The sessions port the MCP module calls (design §10): this computer's sessions and the linked machines' */
  readonly sessions: SessionsPort
  private readonly meta = this.table.meta
  /**
   * The usage (usage/): every model request's cache figures over the last day, per tool (docs/agent-host/prompt-cache.md), read by
   * `usageFor`; the same requests summed per hour and kept, with the limit windows' readings (docs/agent-host/usage.md "Usage over time")
   */
  readonly usage: HostUsage
  /** The compaction and the context meter (sessions/context): where agents compact, a session's own request, the context notices */
  readonly context: SessionContext
  /**
   * The projects (projects/): the registry, adding and making one, deleting one, the Assistant's trust commands, the git panel
   * and files (projects/workspace), and the helpers the core reads them with
   */
  readonly projects: SessionProjects
  /** The agent tools this host runs: the default one, labels, accounts, whether one can start now (tool-registry.ts) */
  readonly toolRegistry: ToolRegistry
  /** The cards the host raises in a session's approval slot, the rests they were raised in, and the remembered approvals (sessions/cards) */
  readonly cards: SessionCards
  /** What a session's process is launched with: setting files, read grants, the Assistant's memory and skills (launch-inputs.ts) */
  private readonly launchInputs: LaunchInputs
  /** The sidebar order of sessions and the grid's panels (session-layout.ts) */
  readonly layout: SessionLayout
  /** What is changed on a session: settings, name, read mark, background tasks, CLI move notices (session-settings.ts) */
  readonly sessionSettings: SessionSettings
  /** start_agent on this computer, and who owns a child session's work (sessions/children) */
  readonly children: SessionChildren
  /**
   * The linked machines' sessions (sessions/remote): a linked machine's events and what a hub reads of this host (linkedHost), the
   * children start_agent starts there (remoteAgents), the sessions port across them, and the reader main.ts plugs in
   */
  readonly remote: SessionRemote
  /** The handoff: the window's and the Assistant's, its note, and the move of the original's children and apps (sessions/handoff) */
  readonly handoffs: SessionHandoff
  /** A session's `interruption` kept with its events, the reconnect clocks, and a quit's stop (interruption-watch.ts) */
  private readonly interruptions: InterruptionWatch
  /** A stopped turn waiting for its cause to clear to be continued: an overloaded provider, the network, a usage limit (turn-continue.ts, #1693, #1415) */
  readonly turnContinue: TurnContinue
  /** What a session's process was started with, kept for the next host, and the restart a change needs (launch-records.ts) */
  readonly launches: LaunchRecords
  /** Whether worktree branches have landed on their trunk, by git or by their PR (merge-checks.ts) */
  readonly merges: MergeChecks
  readonly machines: HostMachines
  /** The Assistant's get_preferences and set_preferences (preferences-flow.ts) */
  /** The preferences (preferences/): their store is `prefs`; main.ts makes the theme files and the hub's offer through it */
  readonly preferences: HostPreferences
  /** The Assistant's app upkeep commands (app-upkeep-flow.ts) */
  /** The apps (apps/index.ts): the sessions an app owns, the app upkeep commands, and what main.ts builds the app parts with */
  readonly appsModule: HostApps
  /** An agent's update_centralu: check, install and apply, behind its preset and the person's card (updates-asked.ts) */
  readonly updatesAsked: UpdatesAsked
  /** The updates (updates/): main.ts makes the update service, the apply broker and the agent versions through it */
  readonly updatesModule: HostUpdates
  /** The screen's preferences and workspace layout (ui-preferences.ts) */
  readonly prefs: UiPreferenceStore
  /** The external app runtime as the sessions meet it: attached apps, on-demand access, the broker (session-app-wiring.ts) */
  readonly apps: SessionAppWiring
  /** The tools a session receives: its profile, its bundle, the reader's set (session-tools.ts) */
  readonly tools: AgentTools
  /** The conversations a tool keeps on its own side: listing, holders, import and catch-up (external-conversations.ts) */
  readonly externals: ExternalConversations
  /** What a session's events leave in the store: streamed messages, rows, images (session-record.ts) */
  readonly record: SessionRecord
  /** What the host asks a tool outside a turn: commands, usage, models (tool-queries.ts) */
  readonly toolQueries: ToolQueries
  /** The sessions an external app owns: the agents it asks for (app-sessions.ts) */
  /** The session archive, the purge and the person's star, and the Assistant's archive and housekeeping commands (sessions/archive) */
  readonly archive: SessionArchive
  /** When a session's process is replaced, and the background work a restart waits for (restart-policy.ts) */
  private readonly restartPolicy: RestartPolicy
  /** A worktree session's worktree and its recovery snapshots (sessions/worktree) */
  readonly worktree: SessionWorktree
  /** The Assistant's reports from linked machines' sessions, and the work they pause on (linked-reports.ts) */
  /** A session's process brought up, for a new session or a wake, and what it launches with (session-start.ts) */
  readonly starts: SessionStarts
  /** What a session's tool says, received and settled, and what goes into its conversation (session-events.ts) */
  readonly events: SessionEvents
  /** The mailbox's view of the sessions: its hooks, whether a session can take mail now, stop notices, seat rules (mail-sessions.ts) */
  readonly mail: SessionMail
  /** What goes into a session's turn from outside its tool: messages, approvals, answers, a Stop, and the waits on a turn (turn-inputs.ts) */
  readonly inputs: TurnInputs
  /** A session's process: woken, switched, put to sleep, restarted, and whether it is idle (session-processes.ts) */
  readonly processes: SessionProcesses
  /** What this host takes over at its start and how it lets the sessions go: a quit, a handover, an update's stop (host-tenure.ts) */
  readonly tenure: HostTenure
  /** The Assistant: its making, its proposals and skills, the bridge's door to its tools (assistant-slot.ts) */
  readonly assistantSlot: SessionAssistant
  /**
   * The installed version of a tool as last read (#297, agent-versions.ts), or null. A process started now runs it,
   * so a session carries it as its `agentVersion` until the process reports its own; it is also what the keeper's
   * tag records, because a process the next host adopts does not report again.
   */
  private versionHint: ((tool: ToolName) => string | null) | null = null
  private readonly worktreeRoot: string

  constructor(
    private readonly wiring: ManagerWiring,
    private store: Store,
    private adapters: Map<ToolName, AgentAdapter>,
    private emit: (e: NormalizedEvent) => void,
    /**
     * The host's own address, and the credential for one session's bridge. The port is only decided
     * after listen(), so this is received as a **function to ask**, not a value. The bridge for
     * adapters that cannot attach to the tool in-process (Codex) comes back through this address.
     * The credential opens only that session's bridge calls (`transport/bridge-token.ts`, #382).
     */
    private endpoint?: (sessionId: string) => { url: string; token: string; credential?: string } | null,
    private keeperOpts: {
      /** Root under which worktrees are created: the data folder's (`worktreesFolder`) unless a test names one */
      worktreeRoot?: string
      /**
       * The data folder's list of the turns an update cut (#1618, updates/update-resume.ts): the host before this one wrote
       * it as it stopped, and each listed session this start finds mid-turn with no process is continued once
       * (`TurnContinue.wakeAfterUpdate`). This host writes it in turn when a linked hub stops it for an update (`stopForUpdate`)
       */
      updateResume?: UpdateResumeFolder
      /**
       * When the last host was told the system was ending, as it wrote it (lifecycle/system-end.ts, #1397): a session
       * in a turn the host lost, or ended by `adapter_crashed` about then, stopped because of that, and says so
       */
      systemEnd?: SystemEnd | null
    } = {},
  ) {
    this.worktreeRoot = keeperOpts.worktreeRoot ?? worktreesFolder()
    this.tenure = new HostTenure(this.parts())
    this.projects = wireProjects({
      host: this.parts(),
      files: {
        session: (sessionId) => this.meta.get(sessionId),
        store,
        // `this.emit` is wrapped below; looked up when a change goes out, not now
        emit: (e) => this.emit(e),
      },
    })
    this.prLookup = this.projects.branchPr
    this.toolRegistry = new ToolRegistry(this.parts())
    this.launchInputs = new LaunchInputs(this.parts())
    this.layout = new SessionLayout(this.parts())
    this.remote = wireRemote({ host: this.parts() })
    this.sessionSettings = new SessionSettings(this.parts())
    this.cards = wireCards({ host: this.parts() })
    this.children = wireChildren({ host: this.parts() })
    this.usage = wireUsage({
      billingOf: (tool) => this.adapters.get(tool)?.cacheBilling ?? 'anthropic',
      usage: store.usage,
      accountOf: async (tool) => (await this.toolRegistry.accountFor(tool)).fingerprint ?? '',
      names: () => {
        const projects = new Map(store.projects.listProjects().map((x) => [x.id, x.name]))
        return { session: (id) => this.meta.get(id)?.name ?? store.trash.trashedSession(id)?.session.name, project: (id) => projects.get(id) }
      },
    })
    this.startUsageHistory()
    this.handoffs = wireHandoff({ host: this.parts() })
    this.sessions = this.sessionsPort()
    this.tools = this.wiring.tools(this.parts(), { sessions: this.sessions, apps: localApps(this.parts()) })
    this.apps = new SessionAppWiring(this.parts())
    this.preferences = wirePreferences({ host: this.parts() })
    this.prefs = this.preferences.store
    this.updatesModule = wireUpdates({ host: this.parts() })
    this.updatesAsked = this.updatesModule.asked
    this.machines = wireMachines({ host: this.parts() })
    this.appsModule = wireApps({ host: this.parts() })
    this.merges = new MergeChecks(this.parts())
    this.launches = new LaunchRecords(this.parts())
    this.interruptions = new InterruptionWatch(this.parts())
    // Centralu's own housekeeping, which asks nothing of the person: placed for Centralu, so the line starts closed and its capsule says what happened (#2338)
    const compactNotice = (id: string, text: string, label: string) => this.events.onEvent({ type: 'notice', sessionId: id, level: 'info', from: 'Centralu', label, audience: 'centralu', text })
    this.context = wireContext({
      settings: store.settings,
      texts: this.wiring.texts.compact,
      setting: () => autoCompactOf(this.prefs.uiPreferences()),
      compaction: {
        sessions: () => this.table.listSessions(),
        session: (id) => this.meta.get(id),
        idle: (id) => this.processes.sessionIdle(id),
        running: (id) => this.table.isLive(id),
        ready: (id) => this.mail.view.takesTurn(id),
        command: (id, tool, focus) => {
          const handle = this.handles.get(id)
          if (handle?.compactCommand) return handle.compactCommand(focus)
          return this.adapters.get(tool)?.compactCommand?.(focus) ?? '/compact'
        },
        send: (id, text) => this.events.sendCompact(id, text),
        // An ordinary turn of the session's own, in Centralu's channel with no user row; a session with no process is woken for it
        sendThen: (id, text, line, label) =>
          this.events.deliverMail(id, { text, quiet: false, line, label, audience: 'centralu' }, { leaving: () => this.tenure.disposing, atRest: () => this.mail.view.takesTurn(id) }),
        // What waits to start a turn behind the compact turn: what the tool holds (a tool that cannot say answers null) and mail waiting for the session
        queued: (id) => {
          const held = this.handles.get(id)?.queuedInputs?.()
          const mail = this.mail.view.hooks?.waiting?.(id) ?? false
          return mail || (held === undefined ? null : held > 0)
        },
        warnCycles: (id, count) => this.mail.view.hooks?.compactCycles?.(id, count),
        nudge: (id, text) => this.handles.get(id)?.nudge?.(text) ?? false,
        notice: compactNotice,
      },
      nudges: {
        session: (id) => this.meta.get(id),
        // Every session has the sessions tool, whose compact action this nudges toward
        hasCompactTool: (id) => this.mail.view.canReadMail(id),
      },
    })
    this.externals = new ExternalConversations(this.parts())
    this.record = new SessionRecord(this.parts())
    this.toolQueries = new ToolQueries(this.parts())
    this.archive = wireArchive({ host: this.parts(), housekeepingTexts: wiring.texts.housekeeping })
    this.restartPolicy = new RestartPolicy(this.parts())
    this.worktree = wireWorktree({ host: this.parts() })
    this.starts = new SessionStarts(this.parts())
    this.events = new SessionEvents(this.parts())
    this.mail = wireMail({ host: this.parts() })
    this.inputs = new TurnInputs(this.parts())
    this.processes = new SessionProcesses(this.parts())
    this.turnContinue = new TurnContinue({
      updates: this.updatesModule,
      texts: this.wiring.texts.parts.sessionTexts,
      meta: this.meta,
      writeSession: this.table.writeSession,
      leaving: () => this.tenure.disposing,
      compactTurn: (id) => this.context.selfCompaction.compactTurn(id),
      running: (id) => this.table.isLive(id),
      settings: () => autoContinueOf(this.prefs.uiPreferences()),
      reachable: async (tool) => {
        const url = await this.adapters.get(tool)?.apiUrl?.()
        return url ? apiAnswers(url) : true
      },
      note: (e) => this.events.onEvent(e),
      changed: (m) => {
        this.store.sessions.upsertSession(m)
        this.emit({ type: 'interruption', sessionId: m.id, interruption: m.interruption ?? null })
      },
      updateStep: (cut, step, err) => this.tenure.updateStep(cut, step, err),
      // Through Centralu's channel: sent only while the wait still stands (a Stop or a message of the person's takes it away, even while a restart is waited out)
      send: (id, note, gate) => {
        const skipLine = () => !note.line || (note.cause === 'update' && this.tenure.leavingForUpdate())
        return this.events
          .deliverMail(id, { text: note.text, quiet: false, line: note.line, label: note.label, skipLine }, {
            leaving: () => this.tenure.disposing,
            // The last check before the tool is given the note (deliverMail asks it once, right before): passed, the turn is the tool's
            atRest: () => {
              // A held retry continues a turn that is still running; a stop's continue starts one at rest; an update's gate says both itself
              const stands = gate.live() && (note.cause === 'update' || inTurn(this.meta.get(id)?.state ?? 'idle') === (note.cause === 'overloaded'))
              if (stands) gate.handed()
              return stands
            },
          })
          // Stopped or taken over while it waited: nothing was sent, and nothing failed
          .catch((err: unknown) => {
            if (!(err instanceof this.mail.MailNotAtRest)) throw err
          })
      },
    })
    this.assistantSlot = wireAssistant({ host: this.parts() })
    const rawEmit = this.emit
    this.emit = (full) => {
      /*
       * Every event leaves the host here, and a tool's whole record does not leave with it (#221): the store keeps a
       * call's `input` and a result's `output`, and the UI and the apps get the card. One `cat` of a large file would
       * otherwise go to every window and sit in the reconnect log (transport/event-log.ts).
       */
      rawEmit(withoutToolRecord(full))
    }
    this.tenure.restoreAtStart()
    this.assistantSlot.renameFromOldName()
    /*
     * Sweeps orphaned handoff notes (#106). **Why startup is a safe moment for this**: no handoff is
     * in progress right now — a note being read mid-flight cannot be cleaned up out from under
     * someone. A failure here is no reason to block session restore, so it is not awaited.
     */
    void this.handoffs.handoffNotes.sweepOrphanHandoffNotes().catch(() => {})
    void this.archive.trash.sweepSessionFiles()
    // Worktree folders a removal left part way (#2344); listed now, before this host can make one of its own
    this.worktreeSweep = this.worktree.worktrees.sweepLeftoverWorktrees().catch((e: Error) => console.error(`[worktree] the sweep of leftover worktrees stopped: ${e.message}`))
    // Recovery folders a purge moved aside and never finished with (#647): back for an entry still in the session archive, gone otherwise
    // Not awaited here; a purge waits for it, so it never reads the folder while it is still aside
    this.recoveryRepair = this.worktree.repairWorktreeRecoveryRemovals((id) => store.trash.isTrashed(id)).catch((e) => console.error(`[archive] recovery folders left by an interrupted purge were not repaired: ${errorMessage(e)}`))
    /*
     * Merge detection also runs once at startup (#69) — a merge could have happened in a terminal
     * while the app was off. A failure here is no reason to block session restore, so it is not
     * awaited.
     */
    for (const pid of new Set(
      [...this.meta.values()].filter((s) => s.worktree && s.projectId).map((s) => s.projectId as string),
    )) {
      this.merges.checkMergedInBackground(pid)
    }
  }

  /** The linked machines as `machines.list` answers (#1220), for the Assistant's list_machines; none until wired */
  private machineList: () => MachineInfo[] = () => []

  useMachineList(list: () => MachineInfo[]): void {
    this.machineList = list
  }

  /** The window's RPC as the router answers it, for the Assistant's settings commands (#1219); main.ts wires it */
  useWindowRpc(rpc: WindowRpc): void {
    this.preferences.flow.useRpc(rpc)
    this.archive.trashFlow.useRpc(rpc)
    this.projects.trust.useRpc(rpc)
    this.appsModule.upkeep.useRpc(rpc)
    this.archive.housekeepingFlow.useRpc(rpc)
  }

  /** The linked machines' sessions, for the Assistant's and a trusted reader's reading tools (#82 phase 4, #984). None without links */
  private linkedReader: LinkedSessions | null = null

  /** The reader is made here with the sessions words the host wired (`texts.parts.sessionTexts`), as every module is */
  useLinkedReader(make: (texts: SessionTexts) => LinkedSessions): void {
    this.linkedReader = make(this.wiring.texts.parts.sessionTexts)
  }

  /** The startup repair of recovery folders an interrupted purge left aside (#647) */
  private recoveryRepair: Promise<void> = Promise.resolve()
  /** The start's sweep of leftover worktree folders (`WorktreeSessions.sweepLeftoverWorktrees`); never rejects */
  readonly worktreeSweep: Promise<void>

  /**
   * Usage over time (docs/agent-host/usage.md "Usage over time"): the figures an earlier run of this host stored come back into the
   * cache ledger, and the recorder starts writing this run's. A store that cannot be read costs the history only.
   */
  private startUsageHistory(): void {
    try {
      this.store.usage.sweepOrphans()
      const now = Date.now()
      this.usage.ledger.restore(this.store.usage.buckets(hourFloor(now - 24 * HOUR_MS), now + HOUR_MS))
    } catch (err) {
      console.error(`[usage] could not restore the cache figures: ${errorMessage(err)}`)
    }
    this.usage.recorder.start(
      () => [...new Set([...this.handles.keys()].map((id) => this.meta.get(id)?.tool).filter((t): t is ToolName => t !== undefined))],
      (tool) => this.toolQueries.usageFor(tool),
    )
  }

  /**
   * Where this session actually runs. **The stored path beats the recomputed one** (issue #28).
   *
   * Recomputing this on every start is what orphaned the Assistant. The data directory was
   * renamed, `assistantHome()` dutifully answered with the new path, and Claude Code — which
   * files conversations **by working directory** — went looking somewhere this session's history
   * had never been written. The tool said "not found"; the app called it a deletion. A session's
   * history lives where the session started, so that is the path we read back, not one we
   * re-derive from things that can move underneath it.
   *
   * A worktree session was the first case of this rule: reverting to the project path on resume
   * would silently break isolation while the person still believed it was isolated. Now a worktree's
   * path is also just this same single value, stamped once at creation — not a special case, part of
   * the rule itself.
   *
   * Rows written before v14 have no stored path — the migration deliberately leaves the
   * assistant NULL rather than touching the user's home (see step 14 in store/migrations/v13-v27.ts). Derive
   * theirs once, here, and write it down; from then on the next rename cannot move them either.
   */
  private cwdFor(m: SessionInfo): string {
    const stored = this.store.sessions.sessionCwd(m.id)
    if (stored) return stored
    const derived = m.worktree?.path ?? this.projects.registry.cwdOf(m.projectId)
    this.store.sessions.setSessionCwd(m.id, derived)
    return derived
  }

  private partsHost: ManagerParts | undefined
  /**
   * What the modules moved out of this manager reach of it (#428), one object for all of them, made once on first use.
   * Each module's own host type (`HandoffFlowHost`, `HostCardsHost`, `RemoteAgentsHost`, …) picks what it may use; this
   * is the one place that says how each name reaches the manager. Its fields are getters, read when used and never
   * kept: `emit` is re-wrapped in the constructor, and a kept value would leave a module on the old one (#757 review:
   * `reorderSessions` used to replace `meta`; it sorts it in place since #1143). Each
   * module used to get an object of its own, twelve of them repeating the same getters.
   */
  private parts(): ManagerParts {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the getters below read this manager's fields when used
    const self = this
    return (this.partsHost ??= {
      get adapters() {
        return self.adapters
      },
      interrupt: (id) => self.inputs.interrupt(id),
      mailPort: () => self.mail.view.hooks?.mail ?? null,
      roleMoved: (toId) => self.mail.view.hooks?.roleMoved?.(toId),
      compactEvent: (e, ended) => {
        try {
          self.context.selfCompaction.observe(e, ended)
        } catch (err) {
          console.error(`[compact] ${e.sessionId?.slice(0, 8) ?? '?'}: ${errorMessage(err)}`)
        }
        try {
          self.context.contextNudges.observe(e)
        } catch (err) {
          console.error(`[compact] ${e.sessionId?.slice(0, 8) ?? '?'}: ${errorMessage(err)}`)
        }
      },
      applyStateHint: (...a) => self.events.applyStateHint(...a),
      get appsHub() {
        return self.apps.appsHub
      },
      get appSessions() {
        return self.appsModule.sessions
      },
      get appsModule() {
        return self.appsModule
      },
      get machines() {
        return self.machines
      },
      get preferences() {
        return self.preferences
      },
      get updates() {
        return self.updatesModule
      },
      get apps() {
        return self.apps
      },
      askHost: (...a) => self.cards.hostCards.askHost(...a),
      askChange: (card) => askChange(self.cards.hostCards, card),
      levelsAllowed,
      isAppAgentSession: (m) => self.apps.isAppAgentSession(m),
      presetAsks: (...a) => self.presetAsks(...a),
      backgroundTasksKey: (...a) => self.launches.backgroundTasksKey(...a),
      mailTask: (...a) => self.mail.view.mailTask(...a),
      appMail: (...a) => self.mail.view.appMail(...a),
      stoppedBy: (id, by) => {
        const address = self.mail.view.addressOf(by)
        if (address) self.mail.view.stoppedBy(id, address)
      },
      get linkedMail() {
        return self.mail.view.linkedMail
      },
      get usage() {
        return self.usage
      },
      get cacheLedger() {
        return self.usage.ledger
      },
      get usageRecorder() {
        return self.usage.recorder
      },
      forgetUsage: (id) => {
        self.usage.recorder.forget(id)
        self.usage.ledger.forget(id)
      },
      usageFor: (...a) => self.toolQueries.usageFor(...a),
      get modelWindows() {
        return self.context.modelWindows
      },
      get context() {
        return self.context
      },
      get approvalRules() {
        return self.cards.approvalRules
      },
      get starts() {
        return self.starts
      },
      get inputs() {
        return self.inputs
      },
      refuseWhileLettingGo: () => self.tenure.refuseWhileLettingGo(),
      get cardRests() {
        return self.cards.cardRests
      },
      joinsRunningTurn: (sessionId) => {
        const tool = self.meta.get(sessionId)?.tool
        return tool !== undefined && self.adapters.get(tool)?.capabilities.midTurnInput === true
      },
      contextAtRequest: (sessionId) => {
        const tool = self.meta.get(sessionId)?.tool
        return tool !== undefined && self.adapters.get(tool)?.contextAtRequest === true
      },
      get children() {
        return self.children.children
      },
      userAppFolders: () => {
        const rt = self.apps.appsHub?.rt
        return rt ? Object.keys(self.store.adoption.adopted()).map((appId) => rt.userAppDir(appId)) : []
      },
      get lettingGo() {
        return self.tenure.lettingGo()
      },
      get closing() {
        return self.tenure.disposing
      },
      createSession: (...a) => self.starts.createSession(...a),
      cwdFor: (...a) => self.cwdFor(...a),
      cwdOf: (...a) => self.projects.registry.cwdOf(...a),
      defaultToolFor: (...a) => self.toolRegistry.defaultToolFor(...a),
      get remoteAgents() {
        return self.remote.remoteAgents
      },
      get disposing() {
        return self.tenure.disposing
      },
      get emit() {
        return self.emit
      },
      get endpoint() {
        return self.endpoint
      },
      exportHandoffRecord: (...a) => self.handoffs.handoffNotes.exportHandoffRecord(...a),
      get events() {
        return self.events
      },
      get externals() {
        return self.externals
      },
      firstTool: (...a) => self.toolRegistry.firstTool(...a),
      mailPoke: (id) => {
        try {
          self.mail.view.hooks?.sessionChanged(id)
        } catch (e) {
          console.error(`[mail] ${id.slice(0, 8)}: ${errorMessage(e)}`)
        }
      },
      mailStopped: (id, why, error) => self.mail.view.mailStopped(id, why, error),
      mailTurnEnded: (id) => self.mail.view.mailTurnEnded(id),
      mailRuns: (id) => self.mail.view.mailRuns(id),
      mailWork: (id) => {
        try {
          return self.mail.view.hooks?.openWork?.(id) ?? []
        } catch (e) {
          console.error(`[mail] ${id.slice(0, 8)}: its open work could not be read (${errorMessage(e)})`)
          return null
        }
      },
      mailHandOver: (...a) => self.mail.view.hooks?.handOver?.(...a) ?? [],
      mailHandOverPreview: (from, to) => {
        try {
          return self.mail.view.hooks?.handOverPreview?.(from, to) ?? []
        } catch (e) {
          console.error(`[mail] ${from.slice(0, 8)}: what a handoff would move could not be read (${errorMessage(e)})`)
          return null
        }
      },
      mailGone: (id, how) => {
        try {
          self.mail.view.hooks?.sessionGone(id, how)
        } catch (e) {
          // The trash move has happened and is not undone by the mailbox: the delivery sweep moves the work on at its next run
          console.error(`[mail] ${id.slice(0, 8)}: the work it held could not be moved on (${errorMessage(e)}); the next sweep does it`)
        }
      },
      forgetCommits: (...a) => self.events.forgetCommits(...a),
      handoffNoteBytes: (...a) => self.handoffs.noteBytes(...a),
      writeHandoffNote: (...a) => self.handoffs.writeNote(...a),
      workspace: (...a) => self.projects.files.workspace(...a),
      handleSink: () => self.processes.handleSink(),
      get processes() {
        return self.processes
      },
      get mail() {
        return self.mail
      },
      get merges() {
        return self.merges
      },
      get files() {
        return self.projects.files
      },
      get projectRegistry() {
        return self.projects.registry
      },
      get projects() {
        return self.projects
      },
      get selfCompaction() {
        return self.context.selfCompaction
      },
      stopSelfCompaction: () => self.context.stop(),
      get handles() {
        return self.handles
      },
      putHandle: self.table.putHandle,
      dropHandle: self.table.dropHandle,
      handoffHeir: (...a) => self.handoffs.handoffNotes.handoffHeir(...a),
      get handoffChildren() {
        return self.handoffs.handoffChildren
      },
      get handoffNotes() {
        return self.handoffs.handoffNotes
      },
      get hostCards() {
        return self.cards.hostCards
      },
      get interruptions() {
        return self.interruptions
      },
      get turnContinue() {
        return self.turnContinue
      },
      get keeperOpts() {
        return self.keeperOpts
      },
      get launches() {
        return self.launches
      },
      get leaving() {
        return self.processes.leaving
      },
      get linkedReader() {
        return self.linkedReader
      },
      listCommands: (...a) => self.toolQueries.listCommands(...a),
      listSessions: (...a) => self.table.listSessions(...a),
      migrateApprovedMcpServers: (...a) => self.assistantSlot.proposals.migrateApprovedMcpServers(...a),
      get meta() {
        return self.meta
      },
      putSession: self.table.putSession,
      writeSession: self.table.writeSession,
      dropSession: self.table.dropSession,
      orderSessions: self.table.orderSessions,
      refreshLaunchSettings: (...a) => self.launches.refreshLaunchSettings(...a),
      appSessionMoved: (sessionId, projectId) => self.apps.appsHub?.sessionMoved(sessionId, projectId),
      appNamesMoved: () => {
        self.apps.appAccess?.reload()
        self.apps.appsHub?.reloadNames()
      },
      trashWithProject: (sessionId) => self.archive.trash.trashWithProject(sessionId),
      forgetProjectApps: (projectId) => self.apps.appsHub?.rt.forgetProject(projectId),
      get trash() {
        return self.archive.trash
      },
      modelsWithin: (...a) => self.toolQueries.modelsWithin(...a),
      listModels: (...a) => self.toolQueries.listModels(...a),
      moveChildren: (...a) => self.handoffs.handoffChildren.moveChildren(...a),
      notBeingRemoved: (...a) => self.notBeingRemoved(...a),
      observeCommit: (...a) => self.events.observeCommit(...a),
      openSession: (...a) => self.openSession(...a),
      assistantMemory: (...a) => self.launchInputs.assistantMemory(...a),
      centraluToolsFor: (...a) => self.assistantSlot.centraluToolsFor(...a),
      seat: () => self.seat(),
      sessionReads: (...a) => self.sessionReads(...a),
      archive: (_callerId, sessionId) => self.archive.archive(sessionId),
      startAgent: (...a) => self.children.start(...a),
      onEvent: (e: NormalizedEvent, from?: SessionHandle | null) => self.events.onEvent(e, from),
      get proposals() {
        return self.assistantSlot.proposals
      },
      get prLookup() {
        return self.prLookup
      },
      get prPollMs() {
        return self.prPollMs
      },
      get prCheckedAt() {
        return self.merges.prCheckedAt
      },
      projectInfo: (...a) => self.projects.registry.projectInfo(...a),
      projectRow: (...a) => self.projects.registry.projectRow(...a),
      projectTrusted: (...a) => self.projects.registry.projectTrusted(...a),
      trustGate: (...a) => self.projects.registry.trustGate(...a),
      get record() {
        return self.record
      },
      get recoveryRepair() {
        return self.recoveryRepair
      },
      rememberBackgroundTasks: (...a) => self.launches.rememberBackgroundTasks(...a),
      rename: (...a) => self.sessionSettings.rename(...a),
      requireHandle: (...a) => self.requireHandle(...a),
      get restartPolicy() {
        return self.restartPolicy
      },
      restartSession: (...a) => self.processes.restartSession(...a),
      resumeSession: (...a) => self.processes.resumeSession(...a),
      get resuming() {
        return self.processes.resuming
      },
      get running() {
        return self.processes.running
      },
      sessionsInside: (...a) => self.sessionsInside(...a),
      sessionOf: (...a) => self.sessionOf(...a),
      setStarred: (...a) => self.archive.star(...a),
      settingFilesFor: (...a) => self.launchInputs.settingFilesFor(...a),
      settleState: (...a) => self.events.settleState(...a),
      linkedChild: (sessionId) => self.remote.remoteAgents.named(sessionId),
      assistantSkills: () => self.launchInputs.assistantSkills(),
      stopWatchingReconnect: (...a) => self.interruptions.stopWatchingReconnect(...a),
      get store() {
        return self.store
      },
      sweepOrphanHandoffNotes: (...a) => self.handoffs.handoffNotes.sweepOrphanHandoffNotes(...a),
      notice: (...a) => self.mail.view.notice(...a),
      tellStart: (callerId, told) => self.mail.view.notice(callerId, self.wiring.texts.parts.startTexts.told(told)),
      ...self.wiring.texts.parts,
      roleOf: (...a) => self.tools.roleOf(...a),
      toolLabel: (...a) => self.toolRegistry.toolLabel(...a),
      get tools() {
        return self.tools
      },
      nameOf: (id) => {
        const m = self.meta.get(id)
        return m ? labelOf(self.store.messages, m) : id
      },
      toolProblem: (...a) => self.toolRegistry.toolProblem(...a),
      refusal: (...a) => self.toolRegistry.refusal(...a),
      archiveBusy: (...a) => self.archive.trash.archiveBusy(...a),
      get trashing() {
        return self.archive.trash.trashing
      },
      trunkOf: (...a) => self.projects.registry.trunkOf(...a),
      turnRunning: (...a) => self.inputs.turnRunning(...a),
      get turnObservers() {
        return self.inputs.turnObservers
      },
      uiPreferences: (...a) => self.prefs.uiPreferences(...a),
      untilWakeWithdrawn: (...a) => self.processes.untilWakeWithdrawn(...a),
      get updateApplyConsents() {
        return self.updatesAsked.updateApplyConsents
      },
      get versionHint() {
        return self.versionHint
      },
      get worktreeRoot() {
        return self.worktreeRoot
      },
      get worktrees() {
        return self.worktree.worktrees
      },
      stageWorktreeRecoveryRemoval: (...a) => self.worktree.stageWorktreeRecoveryRemoval(...a),
      worktreeRecoveryBytes: (...a) => self.worktree.worktreeRecoveryBytes(...a),
      get layout() {
        return self.layout
      },
    })
  }

  private seatHost: AssistantSeatHost | undefined
  /**
   * What the Centralu tools reach of this manager (#428), made once on first use. Its fields are read when a tool
   * runs, never kept: a kept value would leave the tools on an old one (#757 review, when `reorderSessions` still replaced
   * `meta`; it sorts it in place since #1143).
   */
  private seat(): AssistantSeatHost {
    const parts = this.parts()
    const proposals = () => this.assistantSlot.proposals
    const projects = () => this.projects
    return (this.seatHost ??= {
      get store() {
        return parts.store
      },
      get meta() {
        return parts.meta
      },
      seatTexts: this.wiring.texts.seat,
      get emit() {
        return parts.emit
      },
      get proposals() {
        return proposals()
      },
      projectTrusted: (...a) => parts.projectTrusted(...a),
      get sessionTexts() {
        return parts.sessionTexts
      },
      get projects() {
        return projects()
      },
      get projectLookupTexts() {
        return parts.projectLookupTexts
      },
      updateCentraluAsked: (...a) => this.updatesAsked.updateCentraluAsked(...a),
      linkedReader: () => this.linkedReader,
      updateSettings: (sessionId, settings, by) => this.sessionSettings.updateSettings(sessionId, settings, by),
      createProjectAsked: (sessionId, spec, signal) => this.projects.creation.createProjectAsked(sessionId, spec, signal),
      createProjectOnMachine: (sessionId, reader, machine, spec, signal) => this.projects.creation.createProjectOnMachine(sessionId, reader, machine, spec, signal),
      addFolderAsked: (sessionId, path, signal) => this.projects.creation.addFolderAsked(sessionId, path, signal),
      addFolderOnMachine: (sessionId, reader, machine, path, signal) => this.projects.creation.addFolderOnMachine(sessionId, reader, machine, path, signal),
      machineList: () => this.machineList(),
      machineRequest: (sessionId, req, signal) => this.machines.flow.run(sessionId, req, signal),
      preferencesRequest: (sessionId, req, signal) => this.preferences.flow.run(sessionId, req, signal),
      trashRequest: (sessionId, req, signal) => this.archive.trashFlow.run(sessionId, req, signal),
      trustRequest: (sessionId, req, signal) => this.projects.trust.run(sessionId, req, signal),
      appUpkeepRequest: (sessionId, req, signal) => this.appsModule.upkeep.run(sessionId, req, signal),
      housekeepingRequest: (sessionId, req) => this.archive.housekeepingFlow.run(sessionId, req),
      handoff: (callerId, target, opts, signal) => this.handoffs.handoffFlow.handoff(callerId, target, opts, signal),
      handoffRefused: (...a) => this.handoffs.refused(...a),
    })
  }

  /** The sessions port (design §10): this computer's sessions and the linked machines', one port over both */
  private sessionsPort(): SessionsPort {
    return this.remote.across({ reader: () => this.linkedReader, sessionTexts: this.wiring.texts.parts.sessionTexts, noLinks: this.wiring.texts.parts.remoteTexts.noLinks, address: (id) => this.mail.view.addressOf(id) })
  }

  /** What `callerId` reads of the other sessions (session-reads.ts); `hubView`: a hub's window, with no calling session */
  sessionReads(callerId: string, hubView?: boolean): SessionReads {
    return sessionReads(this.seat(), callerId, hubView)
  }

  /**
   * Whether `action` raises a card for this session (`PRESET_ASKS`), by the caller's own preset read at the boundary, never
   * its project's or parent's; one still starting has its created one (#2159), one gone is `UNKNOWN_PRESET`
   */
  private presetAsks(sessionId: string, action: PresetAction, risky: boolean, log?: string): boolean {
    const preset = (this.meta.get(sessionId) ?? this.apps.starting.get(sessionId))?.permissionPreset ?? UNKNOWN_PRESET
    if (asksAbout(preset, action, risky)) return true
    if (log) console.error(`[permissions] ${preset} session ${sessionId}: ${log} allowed`)
    return false
  }

  /**
   * The other sessions whose folder is inside this worktree (#647): a helper the child started without a worktree of
   * its own works in the child's. One asleep counts too — after a host swap no session has a process, and a message
   * wakes it right there. Removing the worktree under it would lose what it writes next, so cleanup is refused.
   */
  private sessionsInside(target: SessionInfo): SessionInfo[] {
    const root = target.worktree?.path
    if (!root) return []
    const folder = canonicalPath(root)
    return [...this.meta.values()].filter((s) => {
      if (s.id === target.id) return false
      const cwd = this.store.sessions.sessionCwd(s.id) ?? s.worktree?.path
      return !!cwd && isInside(folder, canonicalPath(cwd))
    })
  }

  /** Where the installed CLI versions come from (#297) — wired by the host, like the app runtime */
  useVersionHint(hint: (tool: ToolName) => string | null): void {
    this.versionHint = hint
  }

  /**
   * PR status checker (#76, stage 3). Kept as a field because gh is a network call, and a test cannot
   * measure it — a test swaps this field out instead. prPollMs is also a field for the same reason (a test
   * sets it to 0).
   */
  prLookup: SessionProjects['branchPr']
  prPollMs = 120_000

  private sessionOf(sessionId: string): Readonly<SessionInfo> {
    return this.table.sessionOf(sessionId)
  }

  /** Refuses a session whose worktree, or the worktree its folder is in, is being removed (#647) */
  private notBeingRemoved(sessionId: string): void {
    if (this.worktree.worktrees.worktreeCleanupBlocks(sessionId)) throw rpcError('The session worktree is being removed')
  }

  /** A session that may be woken, sent to or changed now: it exists and no worktree removal holds it (#647) */
  private openSession(sessionId: string): SessionInfo {
    this.notBeingRemoved(sessionId)
    return this.sessionOf(sessionId)
  }

  private requireHandle(sessionId: string): SessionHandle {
    const h = this.handles.get(sessionId)
    if (!h) throw sessionNotFound(sessionId)
    return h
  }
}

