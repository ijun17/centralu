import type { AgentLook, StoredMessage } from '@cc/protocol'
import type { RetryLaterReason } from '../adapters/overloaded.js'
// The sessions module's notes and notices that are no tool's answer, as facts the MCP module words (design §10, `SESSION_TEXTS`)

/**
 * One piece of the original's work a handoff moved to its successor (#693): a session, a start request (handle: its request id), a
 * mail message (handle: its id, #1574), or an app (#1638; name: its `app` find ref). `folded`: a finished child it started, or an
 * unread report of one, counted rather than listed (#1475)
 */
export type MovedChild = {
  handle: string; name: string; state: MovedState; can: MovedCan; project?: string; request?: boolean
  message?: boolean
  app?: boolean
  folded?: boolean
  tool?: string
}

export type MovedState = 'question' | 'approval' | 'working' | 'finished' | 'startCard' | 'attached' | 'notAttached' | 'task' | 'unread' | 'awaiting'

/** The Assistant's handoff of the original (#694) */
export type HandedOffBy = { by: string; tool: string; successorId: string; mode: 'record' | 'agent' }

/** What the new session can do with a moved piece */
export type MovedCan = 'read' | 'stop' | 'none' | 'card' | 'callApp' | 'reachApp' | 'doTask' | 'answer'

/** `count` lines of one side a read did not show; `seq`: where the read that goes on starts */
export type ReadStopped = { budget: number; count: number; side: 'older' | 'newer'; seq: number; viaHub: boolean }

/** A worktree child whose background work still runs, by the work's names */
export type WorkRunning = { name: string; sessionId: string; all: string; stoppable: string | null; other: string | null }

/** Where a worktree started (W20 Note); `moved`: the local branch moved from `was`; `why` null: the repository has no remote */
export type ForkNote =
  | { how: 'asked'; ref: string; sha: string }
  | { how: 'fetched'; there: string; sha: string; moved?: { branch: string; was: string } }
  | { how: 'local'; branch: string; sha: string; why: string | null }
  | { how: 'asRemote'; branch: string; there: string; sha: string }

/**
 * What is known of an id that is no live session (stale-session-id.ts): the archived session's name, the live heir of a handoff,
 * and live sessions of its project with its name; `doing`: what the caller tried
 */
export type StaleId = { doing: 'send' | 'read' | 'act'; trashed: string | null; heir: { name: string; id: string } | null; named: { name: string; id: string }[] }

/** How a held retry of a turn ended without the turn going on (turn-continue.ts): tries spent, a message or a restart first, or the send failed */
export type RetryEnded = { how: 'spent'; tries: number; reason: RetryLaterReason } | { how: 'preempted' | 'restarted' } | { how: 'failed'; error: string }

/** Why a session did not wake (session-start.ts): its tool, a lost resume id, its project, another session holding the conversation, or a delete, a tool switch or a quit while it woke */
export type WakeRefused =
  | { why: 'noAdapter' | 'noResume'; tool: string }
  | { why: 'lostId' | 'noProject' | 'deleted' | 'switched' | 'quitting' }
  | { why: 'held'; by: string }

/** Why a session's conversation was not forked (session-processes.ts) */
export type ForkRefused = { why: 'noConversation' | 'changed' } | { why: 'cannotFork'; tool: string }

/** The source of a message an app sent (M4 B-1, B-4, D-1) — the name comes from its manifest */
export type AppMessageSource = { appId: string; projectId: string | null; name: string }

/**
 * The route an app's text took (docs/security-boundaries/untrusted-text.md): a view's message the person sent from this conversation
 * (`inline`, B-1) or from a pinned view (`pinned`, B-4), work the app asked for (`request`, D-1), or its notice (`notice`, #1161 item 1)
 */
export type AppMessageVia = AppViewPlace | 'request' | 'notice'
export type AppViewPlace = 'inline' | 'pinned'

/** A session the predecessor started (start_agent, or a worktree child of it), as the contents section lists it (#1481) */
export type RecordChild = {
  id: string
  name: string
  state: Exclude<AgentLook, 'waiting'> | 'waiting for the person'
}
/** A background task of the predecessor that is running now (#1481) */
export type RecordBackground = { id: string; kind: string; description: string; timer?: boolean }

/** What a handoff record is built from (tools/handoff-record.ts) */
export type HandoffRecordFacts = {
  name: string
  tool: string
  /** The successor's tool, when known: the header names it after an arrow */
  toTool?: string
  /** The tool's last compaction summary (a codex rollout's), or null for no summary section */
  summary: string | null
  /** All of the session's rows, in time order */
  rows: StoredMessage[]
  /** The seq of the last compaction marker (#303, #267), or null for the recency cap alone */
  pivotSeq: number | null
  cap?: number
  /** The note the predecessor itself took over from (#1481), named in the header, never copied in */
  previousNote?: string | null
  /** The header's line of this session's id and the ids it took over from (#1487, `SessionTexts.lineage`) */
  lineage?: string
  /** For the contents section (#1481): the sessions the predecessor started and its running background work */
  children?: RecordChild[]
  background?: RecordBackground[]
}

export type SessionTexts = {
  lineReadOn(seq: number, offset: number): string
  lineShown(start: number, end: number, total: number): string
  readStopped(fact: ReadStopped): string
  /** For a linked machine from before the budget, whose lines carry no seq */
  machineReadStopped(fact: Omit<ReadStopped, 'seq' | 'viaHub'>): string
  lineage(ids: readonly string[]): string
  movedWork(moved: readonly MovedChild[]): string
  /** The original's one line on what moved where ('' when there is nothing to say) */
  originalTold(fact: { handedOffBy: HandedOffBy | null; heir: { name: string; id: string }; moved: readonly MovedChild[] }): string
  heirTold(fact: { original: { name: string; id: string }; moved: readonly MovedChild[] }): string
  /** What the Assistant reads in place of another session's message */
  sessionMessage(from: { sessionId: string; name: string }): string
  rootApps: string
  workRunning(fact: WorkRunning): string
  forkNote(fact: ForkNote): string
  /** Added to a "not a session" refusal, with its leading space */
  staleId(fact: StaleId): string
  notReadable(id: string): string
  selfNotCompacted: string
  selfBeforeCut: string
  /** Marks a listed project nobody trusted (#984) */
  notTrusted: string
  predecessor(label: string, archived: boolean): string
  beforeCompaction(label: string): string
  /** The line added to the turn's error */
  retryEnded(fact: RetryEnded): string
  wakeRefused(fact: WakeRefused): string
  forkRefused(fact: ForkRefused): string
  /** The handoff record (#78), with no model */
  handoffRecord(fact: HandoffRecordFacts): string
  /** The record's table of parts after `by` lines were put above it */
  shiftPartLines(note: string, by: number): string
  /** Who gives a handoff's instructions: the Assistant, by its name */
  assistantFrom(name: string): string
  appMessageFrame(app: AppMessageSource, text: string, via?: AppMessageVia): string
  scriptMessageFrame(credential: string, text: string): string
}
