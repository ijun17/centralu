import type { WorktreeRecovery } from '../dev-services/worktree-recovery.js'
import type { ChildOwnership } from './child-ownership.js'
import type { ThreadOrigin } from '../dev-services/store/mail-types.js'
import type { AppRef } from '../apps/external/runtime.js'
import type { ToolProfile } from '../apps/contract.js'
import type { AgentRunWait } from './app-agents.js'
import type {
  BackgroundTask,
  ProjectConsentKind,
  ModelOption,
  Attachment,
  CreateSessionParams,
  NormalizedEvent,
  PermissionPreset,
  SessionInfo,
  ToolName,
  UiPreferences,
} from '@cc/protocol'
import type { AgentAdapter, BusyAnswer, ChildRunResult, RoutedCard, LinkedSessions, SessionHandle } from '../adapters/contract.js'
import type { MemoryGate } from './memory-gate.js'
import type { Store } from '../dev-services/store.js'
import type { HostCards } from './host-cards.js'
import type { RestartPolicy } from './restart-policy.js'
import type { WorktreeSessions } from './worktree-sessions.js'
import type { ProjectFiles } from '../dev-services/project-files.js'
import type { LinkedReports } from './linked-reports.js'
import type { LinkedTasks } from '../mail/delegation.js'
import type { SelfCompaction } from './self-compaction.js'
import type { SessionProcesses } from './session-processes.js'

/** The tool a send to another session came through, the task's origin when it goes as mail */
export type SendOrigin = 'agent_session' | 'ask_project' | 'send_to_session'

/** Work one session gives another through `DelegationFlow.delegate`: the words that go in (`frame`) and the caller's own (`task`, its thread) */
export type DelegatedWork = { key: string; callerId: string; sessionId: string; target: { id: string; name: string; path: string }; agent: boolean; via: ThreadOrigin; task: string; frame: string; stillAllowed?: () => string | null }

/** Where a delegation goes (docs/plans/mailbox.md §7.4): a session, a project (null: outside any), the Assistant, or a linked machine's session */
export type DelegationTarget = { sessionId?: string; projectId?: string | null; assistant?: boolean; linked?: boolean }
/** The delegation call as S15 names it: the tool, the target as the sentence names it, and the words given */
export type DelegationCall = { tool: 'start_agent' | 'create_session' | 'mail' | 'send_to_session' | 'ask_project'; target: string; text: string }

/**
 * What the delegation flow reaches of the session manager (#428), typed as the manager declares each member. The
 * manager builds it with getters for its fields, so each is read when used, never kept.
 */
export type DelegationHost = {
  readonly adapters: Map<string, AgentAdapter>
  readonly agentRuns: Map<string, AgentRunWait>
  answerRoutedCard: (callerId: string, sessionId: string, card: string | undefined, text: string) => Promise<ChildRunResult>
  readonly restartPolicy: Pick<RestartPolicy, 'applyDeferredRestart' | 'backgroundKnown'>
  readonly hostCards: Pick<HostCards, 'askHost' | 'withdrawHostAsk'>
  autoBoundaryOpen: (sessionId: string, boundary?: string) => boolean
  /** The project-trust gate (`ProjectRegistry.trustGate`, #2159): null, or the one refusal */
  trustGate: (callerId: string | null, projectId: string | null, boundary: string, quiet?: boolean) => string | null
  /** Whether the project is trusted, read now (`ProjectRegistry.projectTrusted`): for a read, not a crossing (`trustGate`) */
  projectTrusted: (projectId: string | null) => boolean
  /** Why a session's tool would refuse to run it now (`SessionProcesses.toolRefusal`) */
  readonly processes: Pick<SessionProcesses, 'toolRefusal'>
  builderRefOf: (m: Pick<SessionInfo, "id" | "appId" | "projectId">) => AppRef | null
  /** Whether a send reaches the session as a turn it starts now; otherwise it goes as mail (`MailSessionsView.takesSendNow`) */
  takesSendNow: (sessionId: string) => boolean
  /** A send to a session that cannot take it now, as a mail task, or a note that needs no reply (`MailSessionsView.mailTask`) */
  mailTask: (callerId: string, target: SessionInfo, origin: SendOrigin, text: string, note?: boolean, depth?: number) => Extract<BusyAnswer, { state: 'mailed' }> | { error: string }
  /** The caller's tasks to the session not delivered yet, withdrawn (`MailSessionsView.withdrawTasks`); how many */
  withdrawTasks: (callerId: string, sessionId: string) => number
  readonly children: ChildOwnership
  readonly worktrees: Pick<WorktreeSessions, 'cleanUpWorktreeChild'>
  createSession: (params: Omit<CreateSessionParams, "projectId" | "tool"> & { projectId: string | null; tool: ToolName | null; kind?: Exclude<SessionInfo["kind"], "coordinator">; roleAppend?: string; appId?: string | null; builderOf?: AppRef; appAgent?: { outputSchema?: Record<string, unknown>; }; askedBy?: string; forkedFrom?: string; lsp?: boolean; onSetupProblems?: (problems: string[]) => void; onWorktreeBase?: (note: string) => void; }) => Promise<SessionInfo>
  cwdFor: (m: SessionInfo) => string
  /** A session as Centralu's word names it to another: as read_session lists it, or its id once it is gone */
  nameOf: (sessionId: string) => string
  /** Tells a session something in its conversation, never while the host leaves, never throwing (`ChildReports.tellSession`, #428) */
  tellSession: (sessionId: string, text: string, from: { sessionId: string; name: string }, relayed: boolean, forModel?: string) => Promise<boolean>
  /** Centralu's own word to a session: in its mail when its seat reads mail, else in its conversation (`ChildReports.tellFromCentralu`); never throws */
  tellFromCentralu: (sessionId: string, text: string, dedupeKey: string, relayed: boolean) => Promise<boolean>
  /** The seat a session's tools are, which decides the form an answer names a call in (`namedCall`, tool-seats.ts) */
  toolProfileOf: (sessionId: string) => ToolProfile | null
  /** Whether a refusal may name what an archived or handed-off id was to a session's seat (`SessionTools.knowsArchived`) */
  knowsArchived: (sessionId: string, id: string) => boolean
  /** Whether a session is the Assistant's child (`SessionTools.assistantChild`): `cwd` for one not stored yet */
  assistantChild: (m: Pick<SessionInfo, 'id' | 'projectId' | 'askedBy'>, cwd?: string) => boolean
  deliver: (sessionId: string, text: string, attachments: Attachment[] | undefined, from: { sessionId: string; name: string } | undefined, relayed: boolean, fromApp?: undefined, fromAppVia?: 'inline', sendInput?: (handle: SessionHandle, text: string, inputId?: string) => void, stillAllowed?: () => string | null, relayedText?: string) => Promise<void>
  readonly disposing: boolean
  readonly emit: (e: NormalizedEvent) => void
  ensureProjectAccess: (callerSessionId: string, toProjectId: string, access: ProjectConsentKind, what: { text: string; app?: { appId: string; name: string; }; session?: { id: string; name: string; }; }, signal?: AbortSignal) => Promise<{ ok: true; } | { ok: false; error: string; }>
  firstTool: (preferred?: ToolName | null) => ToolName | null
  gitTrust: (projectId: string | null) => { trusted: boolean; }
  /** The host is quitting (`disposing`) */
  readonly closing: boolean
  readonly handles: Map<string, SessionHandle>
  readonly linkedReader: LinkedSessions | null
  /** Work given a session on a linked machine, as a task across the link (`MailSessionsView.linkedTasks`, #1948 step 6); null with no mailbox */
  readonly linkedTasks: LinkedTasks | null
  readonly memoryGate: MemoryGate | null
  readonly meta: Map<string, SessionInfo>
  modelsWithin: (tool: ToolName, ms: number, fresh?: boolean) => Promise<{ models: ModelOption[]; cached: boolean; } | null>
  onEvent: (raw: NormalizedEvent, from?: SessionHandle | null) => void
  ownTasksRunning: (sessionId: string) => BackgroundTask[]
  /** Whether the session's work goes on in a turn Centralu starts for it after a compaction (#2164): its turn's end is not the work's */
  readonly selfCompaction: Pick<SelfCompaction, 'goesOn'>
  readonly readGrants: Map<string, Set<string>>
  rename: (sessionId: string, name: string) => void
  routedCards: (sessionId: string, callerId: string) => RoutedCard[]
  readonly running: Map<string, { model: string | null; effort: string | null; verbosity: string | null; serviceTier: string | null; permissionPreset: PermissionPreset; }>
  sleepSession: (sessionId: string) => Promise<boolean>
  stopBackgroundTask: (sessionId: string, taskId: string) => Promise<void>
  readonly store: Store
  trashSession: (sessionId: string, removeWorktree?: boolean, removeExternal?: boolean, recovery?: WorktreeRecovery, fromCleanup?: boolean) => Promise<void>
  readonly trashing: Map<string, Promise<void>>
  readonly turnObservers: Map<string, Set<AgentRunWait>>
  uiPreferences: () => UiPreferences
  untilCard: (sessionId: string, callerId: string) => { asked: Promise<"asked">; done(): void; }
  /** A project's `origin` remote (#1038); null with no repository or no origin */
  readonly files: Pick<ProjectFiles, 'projectOrigin'>
  /** A linked machine's session's own background work there, as the hub last heard it (`LinkedReports`, #723) */
  readonly linkedReports: Pick<LinkedReports, 'tasksOf'>
  /**
   * §7.4: asked before a delegation creates, starts or delivers anything. S15, the whole refusal the tool answers, when
   * the mailbox refuses it (it has written the record S16 is built from); null when it may go, or with no mailbox
   */
  refusesDelegation: (callerId: string, target: DelegationTarget, call: DelegationCall) => string | null
}
