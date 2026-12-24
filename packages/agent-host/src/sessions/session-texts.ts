import type { AgentLook, StoredMessage } from '@cc/protocol'
import type { HandoffRefused } from './handoff/port.js'
import type { RetryLaterReason } from '../adapters/overloaded.js'
import type { ForkFact } from '../dev-services/git-worktree.js'

export type MovedChild = {
  handle: string; name: string; state: MovedState; can: MovedCan; project?: string
  message?: boolean
  app?: boolean
  folded?: boolean
}

export type MovedState = 'question' | 'approval' | 'working' | 'finished' | 'attached' | 'notAttached' | 'unread' | 'awaiting'

export type HandedOffBy = { by: string; tool: string; successorId: string }

export type MovedCan = 'read' | 'stop' | 'none' | 'callApp' | 'reachApp' | 'answer'

export type ReadStopped = { budget: number; count: number; side: 'older' | 'newer'; seq: number; viaHub: boolean }

export type ForkNote =
  | ForkFact
  | { how: 'asked'; ref: string; sha: string }
  | { how: 'local'; branch: string; sha: string; why: string | null }
  | { how: 'asRemote'; branch: string; there: string; sha: string }

export type StaleId = { doing: 'send' | 'read' | 'act'; trashed: string | null; heir: { name: string; id: string } | null; named: { name: string; id: string }[] }

export type RetryEnded = { how: 'spent'; tries: number; reason: RetryLaterReason } | { how: 'preempted' | 'restarted' } | { how: 'failed'; error: string }

export type WakeRefused =
  | { why: 'noAdapter' | 'noResume'; tool: string }
  | { why: 'lostId' | 'noProject' | 'deleted' | 'switched' | 'quitting' }
  | { why: 'held'; by: string }

export type AppMessageSource = { appId: string; projectId: string | null; name: string }

export type AppViewPlace = 'inline' | 'pinned'

export type RecordChild = {
  id: string
  name: string
  state: Exclude<AgentLook, 'waiting'> | 'waiting for the person'
}
export type RecordBackground = { id: string; kind: string; description: string; timer?: boolean }

export type HandoffRecordFacts = {
  name: string
  tool: string
  toTool?: string
  summary: string | null
  rows: StoredMessage[]
  pivotSeq: number | null
  cap?: number
  previousNote?: string | null
  lineage?: string
  children?: RecordChild[]
  background?: RecordBackground[]
}

export type SessionTexts = {
  handoffRefused(r: HandoffRefused): string
  worktreeSetupNotice(problems: readonly string[]): string
  lineShown(start: number, end: number, total: number): string
  readStopped(fact: ReadStopped): string
  machineReadStopped(fact: Omit<ReadStopped, 'seq' | 'viaHub'>): string
  lineage(ids: readonly string[]): string
  movedWork(moved: readonly MovedChild[]): string
  originalTold(fact: { handedOffBy: HandedOffBy | null; heir: { name: string; id: string }; moved: readonly MovedChild[] }): string
  heirTold(fact: { original: { name: string; id: string }; moved: readonly MovedChild[] }): string
  resetTold(fact: { original: { name: string; id: string } }): string
  sessionMessage(from: { sessionId: string; name: string }): string
  rootApps: string
  forkNote(fact: ForkNote): string
  staleId(fact: StaleId): string
  notReadable(id: string): string
  notTrusted: string
  predecessor(label: string, archived: boolean): string
  retryEnded(fact: RetryEnded): string
  wakeRefused(fact: WakeRefused): string
  handoffRecord(fact: HandoffRecordFacts): string
  shiftPartLines(note: string, by: number): string
  assistantFrom(name: string): string
  handoffCard(fact: { name: string; tool: string; preset: string; instructions: string | undefined }): string
  appMessageFrame(app: AppMessageSource, text: string, via?: AppViewPlace): string
  scriptMessageFrame(credential: string, text: string): string
}
