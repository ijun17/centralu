import type {
  StoredMessage,
  SubagentStepsHeld,
  TrashedRun,
  TrashedSession,
  TrashedSubagentSteps,
} from '@cc/protocol/client'

export interface SearchPort {
  messages(query: string, limit?: number): Promise<{ sessionId: string; seq: number; snippet: string }[]>
}

export interface ApprovalRulesPort {
  list(): Promise<
    {
      id: number
      scope: string
      matcher: string
      decision: string
      createdAt: number
      projectId?: string | null
      sessionId?: string | null
    }[]
  >
  remove(id: number): Promise<void>
}

export interface TrashPort {
  list(): Promise<{
    sessions: TrashedSession[]
    runs: TrashedRun[]
    bytes: number
    unreached?: { machineId: string; name: string }[]
    subagentSteps?: TrashedSubagentSteps[]
  }>
  read(sessionId: string, limit?: number, beforeSeq?: number): Promise<StoredMessage[]>
  purge(sessionId: string): Promise<void>
  empty(): Promise<{ purged: number; failed: { sessionId: string; name: string; error: string }[] }>
  readRun(runId: string, limit?: number, beforeSeq?: number, machine?: string | null): Promise<{ request: string; answer: string; output?: unknown; messages: StoredMessage[] }>
  purgeRuns(runIds: string[], machine?: string | null): Promise<{ purged: number }>
  subagentUsage(): Promise<{ sessions: SubagentStepsHeld[]; unreached?: { machineId: string; name: string }[] }>
  trashSubagentSteps(sessionId: string): Promise<{ steps: number; bytes: number }>
  restoreSubagentSteps(sessionId: string): Promise<void>
  purgeSubagentSteps(sessionId: string, upTo: number): Promise<void>
}
