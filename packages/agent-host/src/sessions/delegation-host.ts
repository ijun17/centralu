import type { RemoteStartTexts } from './remote-agents.js'
import type { SessionTexts } from './session-texts.js'
import type { WorktreeRecovery } from '../dev-services/worktree-recovery.js'
import type { ChildOwnership } from './child-ownership.js'
import type { AppRef } from '../apps/external/runtime.js'
import type { RoleName } from '../apps/contract.js'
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
import type { AgentAdapter, BusyAnswer, LinkedSessions, SessionHandle } from '../adapters/contract.js'
import type { StartTexts, StartTold } from './start-facts.js'
import type { Store } from '../dev-services/store.js'
import type { HostCards } from './host-cards.js'
import type { RestartPolicy } from './restart-policy.js'
import type { ProjectFiles } from '../dev-services/project-files.js'
import type { LinkedReports } from './linked-reports.js'
import type { LinkedTasks } from '../mail/linked-tasks.js'
import type { SelfCompaction } from './self-compaction.js'



/**
 * What the delegation flow reaches of the session manager (#428), typed as the manager declares each member. The
 * manager builds it with getters for its fields, so each is read when used, never kept.
 */
export type DelegationHost = {
  readonly adapters: Map<string, AgentAdapter>
  readonly agentRuns: Map<string, AgentRunWait>
  readonly restartPolicy: Pick<RestartPolicy, 'applyDeferredRestart' | 'backgroundKnown'>
  readonly hostCards: Pick<HostCards, 'askHost' | 'withdrawHostAsk' | 'watchRaised'>
  autoBoundaryOpen: (sessionId: string, boundary?: string) => boolean
  /** The project-trust gate (`ProjectRegistry.trustGate`, #2159): null, or the one refusal */
  trustGate: (callerId: string | null, projectId: string | null, boundary: string) => string | null
  /** Whether the project is trusted, read now (`ProjectRegistry.projectTrusted`): for a read, not a crossing (`trustGate`) */
  projectTrusted: (projectId: string | null) => boolean
  /** Why a session's tool would refuse to run it now (`SessionProcesses.toolRefusal`) */
  readonly processes: { toolRefusal(m: SessionInfo): string | null }
  builderRefOf: (m: Pick<SessionInfo, "id" | "appId" | "projectId">) => AppRef | null
  /** Whether a send reaches the session as a turn it starts now; otherwise it goes as mail (`MailSessionsView.takesSendNow`) */
  takesSendNow: (sessionId: string) => boolean
  /** Work for a session that cannot take it now: mail from the caller that needs its reply (`MailSessionsView.mailTask`) */
  mailTask: (callerId: string, target: SessionInfo, text: string) => Extract<BusyAnswer, { state: 'mailed' }> | { error: string }
  /** `by` stops `sessionId`'s turn now: W19 names it (`MailSessionsView.stoppedBy`) */
  stoppedBy: (sessionId: string, by: string) => void
  readonly children: ChildOwnership
  createSession: (params: Omit<CreateSessionParams, "projectId" | "tool"> & { projectId: string | null; tool: ToolName | null; kind?: Exclude<SessionInfo["kind"], "coordinator">; roleAppend?: string; appId?: string | null; builderOf?: AppRef; appAgent?: { outputSchema?: Record<string, unknown>; }; askedBy?: string; forkedFrom?: string; lsp?: boolean; onSetupProblems?: (problems: string[]) => void; onWorktreeBase?: (note: string) => void; }) => Promise<SessionInfo>
  cwdFor: (m: SessionInfo) => string
  /** A session as Centralu's word names it to another: as `sessions` read lists it, or its id once it is gone */
  nameOf: (sessionId: string) => string
  /** Centralu's own word to a session, stored as a notice in its mail (design §0A, `MailSessionsView.notice`); never throws */
  notice: (sessionId: string, text: string) => void
  /** Tells a start's caller how a start that answered before it ended came out, in the MCP module's words (design §5.8) */
  tellStart: (callerId: string, told: StartTold) => void
  /** The MCP module's words for what a start rests on and why it is refused (sessions/start-facts.ts) */
  readonly startTexts: StartTexts
  /** The MCP module's words for a start on a linked machine (sessions/remote-agents.ts) */
  readonly remoteTexts: RemoteStartTexts
  /** The MCP module's words for the notes and notices of the sessions module (sessions/session-texts.ts) */
  readonly sessionTexts: SessionTexts
  /** A session's role in the role table (tools/roles.ts) */
  roleOf: (sessionId: string) => RoleName | null
  deliver: (sessionId: string, text: string, attachments: Attachment[] | undefined, from: { sessionId: string; name: string } | undefined, relayed: boolean, fromApp?: undefined, fromAppVia?: 'inline', sendInput?: (handle: SessionHandle, text: string, inputId?: string) => void, stillAllowed?: () => string | null, relayedText?: string) => Promise<void>
  readonly disposing: boolean
  readonly emit: (e: NormalizedEvent) => void
  /** Whether `ensureProjectAccess` passes now, with no card (`ProjectConsents.given`) */
  projectAccessGiven: (callerSessionId: string, toProjectId: string, access: ProjectConsentKind, machine: boolean) => boolean
  ensureProjectAccess: (callerSessionId: string, toProjectId: string, access: ProjectConsentKind, what: { text: string; app?: { appId: string; name: string; }; session?: { id: string; name: string; }; machine?: { name: string; project: string }; }, signal?: AbortSignal) => Promise<{ ok: true; } | { ok: false; error: string; }>
  firstTool: (preferred?: ToolName | null) => ToolName | null
  gitTrust: (projectId: string | null) => { trusted: boolean; }
  /** The host is quitting (`disposing`) */
  readonly closing: boolean
  readonly handles: Map<string, SessionHandle>
  readonly linkedReader: LinkedSessions | null
  /** Work given a session on a linked machine, as a task across the link (`MailSessionsView.linkedTasks`, #1948 step 6); null with no mailbox */
  readonly linkedTasks: LinkedTasks | null
  readonly meta: Map<string, SessionInfo>
  modelsWithin: (tool: ToolName, ms: number, fresh?: boolean) => Promise<{ models: ModelOption[]; cached: boolean; } | null>
  onEvent: (raw: NormalizedEvent, from?: SessionHandle | null) => void
  ownTasksRunning: (sessionId: string) => BackgroundTask[]
  /** Whether the session's work goes on in a turn Centralu starts for it after a compaction (#2164): its turn's end is not the work's */
  readonly selfCompaction: Pick<SelfCompaction, 'goesOn'>
  rename: (sessionId: string, name: string) => void
  readonly running: Map<string, { model: string | null; effort: string | null; verbosity: string | null; serviceTier: string | null; permissionPreset: PermissionPreset; }>
  sleepSession: (sessionId: string) => Promise<boolean>
  stopBackgroundTask: (sessionId: string, taskId: string) => Promise<void>
  readonly store: Store
  trashSession: (sessionId: string, removeWorktree?: boolean, removeExternal?: boolean, recovery?: WorktreeRecovery, fromCleanup?: boolean) => Promise<void>
  readonly trashing: Map<string, Promise<void>>
  readonly turnObservers: Map<string, Set<AgentRunWait>>
  uiPreferences: () => UiPreferences
  /** A project's `origin` remote (#1038); null with no repository or no origin */
  readonly files: Pick<ProjectFiles, 'projectOrigin'>
  /** A linked machine's session's own background work there, as the hub last heard it (`LinkedReports`, #723) */
  readonly linkedReports: Pick<LinkedReports, 'tasksOf'>
}

/** The tool bundle a session receives and whether an app stood it up: what its launch, its updates card and its app wiring read */
export type SessionRoleHost = {
  /** The tool bundle a session receives (tool-profiles.ts), null for none */
  roleOf: (sessionId: string) => RoleName | null
  /** Whether a session is an agent an app stood up (M4 D-1) is asked of the app wiring (`SessionAppWiring.isAppAgentSession`) */
  readonly apps: { isAppAgentSession(m: Pick<SessionInfo, 'id' | 'kind' | 'projectId' | 'appId'>): boolean }
}
