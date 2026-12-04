// The sessions module's notes and notices that are no tool's answer, as facts the MCP module words (design §10, `SESSION_TEXTS`)

/**
 * One piece of the original's work a handoff moved to its successor (#693): a session, a start request (handle: its request id), a
 * mail message (handle: its id, #1574), or an app (#1638; name: its `app` find ref). `folded`: a finished child it started, or an
 * unread report of one, counted rather than listed (#1475)
 */
export type MovedChild = {
  handle: string; name: string; state: string; can: MovedCan; project?: string; request?: boolean
  message?: boolean
  app?: boolean
  folded?: boolean
}

/** What the new session can do with a moved piece */
export type MovedCan = 'read' | 'stop' | 'none' | 'card' | 'callApp' | 'reachApp' | 'doTask' | 'answer'

/** `count` lines of one side a read did not show; `seq`: where the read that goes on starts */
export type ReadStopped = { budget: number; count: number; side: 'older' | 'newer'; seq: number; viaHub: boolean }

/** A worktree child whose background work still runs, by the work's names */
export type WorkRunning = { name: string; sessionId: string; all: string; stoppable: string | null; other: string | null }

export type SessionTexts = {
  lineReadOn(seq: number, offset: number): string
  lineShown(start: number, end: number, total: number): string
  readStopped(fact: ReadStopped): string
  /** For a linked machine from before the budget, whose lines carry no seq */
  machineReadStopped(fact: Omit<ReadStopped, 'seq' | 'viaHub'>): string
  lineage(ids: readonly string[]): string
  movedWork(moved: readonly MovedChild[]): string
  movedLabel(c: MovedChild): string
  /** What the Assistant reads in place of another session's message */
  sessionMessage(from: { sessionId: string; name: string }): string
  rootApps: string
  workRunning(fact: WorkRunning): string
}
