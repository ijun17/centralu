import type {
  KnownTool,
  ToolName,
  RpcResult,
  SessionInfo,
  WorktreeChoice,
} from '@cc/protocol/client'
import type {
  SessionSummary,
} from '@cc/core'

export type SessionsSlice = {
  sessions: Record<string, SessionSummary>
  tools: KnownTool[]
  focusedSessionId: string | null
  newSessionFor: string | null
  worktreeProposals: { projectId: string; branch: string }[]
  newSessionWorktree: boolean
  newSessionBranch: string
  newSessionDraft: string
  resuming: Record<string, boolean>
  startingSessions: Record<string, { tool: ToolName; had: readonly string[] }>
  wakeError: Record<string, { reason: string; saidByLine?: true; cannotOpen?: RpcResult<'agents.resumeSession'>['cannotOpen'] }>
  wakeLocked: Record<string, boolean>
  focusSession(id: string | null, opts?: { preferGrid?: boolean; reveal?: boolean; toReply?: boolean }): void
  openWaiting(id: string, opts?: { preferGrid?: boolean }): void
  openNextWaiting(): void
  goToRow(sessionId: string, seq: number): void
  openSearchHit(sessionId: string, seq: number): void
  searchTargets: Record<string, { seq: number; at: number }>
  clearSearchTarget(sessionId: string, at: number): void
  openNewSession(projectId: string | null, opts?: { worktree?: boolean; draft?: string }): void
  startSessionNow(projectId: string, text?: string): Promise<void>
  createSession(
    projectId: string,
    opts: {
      tool: ToolName
      resumeExternalId?: string
      importHistory?: boolean
      worktree?: boolean
      worktreeBranch?: string
      worktreeBase?: string
    },
  ): Promise<SessionInfo>
  restartSession(sessionId: string): Promise<boolean>
  deleteSession(sessionId: string, worktree: WorktreeChoice | undefined, deleteExternal: boolean): Promise<void>
  archiveSession(sessionId: string, worktree: WorktreeChoice | undefined, deleteExternal: boolean): Promise<string[] | null>
  handoffSession(
    sessionId: string,
    opts: { tool: ToolName; deleteOld: boolean },
  ): Promise<void>
  resetAssistant(): Promise<void>
  replacing: Readonly<Record<string, 'handoff' | 'reset'>>
  updateSessionSettings(
    sessionId: string,
    s: {
      model?: string | null
      effort?: string | null
      verbosity?: string | null
      serviceTier?: string | null
    },
  ): Promise<void>
  resumeSession(sessionId: string): Promise<boolean>
  switchTool(sessionId: string, tool: ToolName): Promise<boolean>
  wake(sessionId: string): Promise<void>
  reorderSessions(projectId: string, orderedIds: string[]): Promise<void>
  rename(sessionId: string, name: string): Promise<void>
  setStarred(sessionId: string, starred: boolean): Promise<void>
  markSeen(sessionId: string): Promise<void>
  markDone: (sessionId: string) => Promise<void>
  stopContinue: (sessionId: string) => Promise<void>
}
