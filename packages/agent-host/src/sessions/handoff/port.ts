import type { SessionInfo, ToolName } from '@cc/protocol'
import type { HandoffRefused, HandoffResult } from './handoff-refusal.js'
export type { HandoffRefused }
import type { HandoffChildren, HandoffChildrenHost } from './handoff-children.js'
import type { HandoffFlow, HandoffFlowHost } from './handoff-flow.js'
import type { HandoffNotes, HandoffNotesHost } from './handoff-notes.js'
import type { SessionsModules } from '../other-modules.js'

/** The handoff (docs/architecture.md §2), as the other modules take it from `wire()` */
export type SessionHandoff = {
  /** The Assistant's handoff_session, the window's handoff, its reset of the Assistant, and the end of one a host left part way */
  readonly handoffFlow: Pick<HandoffFlow, 'handoff' | 'forWindow' | 'resetAssistant' | 'finishAssistantReplace'>
  /** The note's record, the heir a handoff left, what a successor may read, and the sweep of notes nobody owns */
  readonly handoffNotes: Pick<HandoffNotes, 'exportHandoffRecord' | 'handoffHeir' | 'handoffReadDirs' | 'sweepOrphanHandoffNotes'>
  /** The original's children and attached apps, given to the successor */
  readonly handoffChildren: Pick<HandoffChildren, 'moveChildren' | 'carriedApps'>
  /** Writes a session's handoff note in its seat's folder (`noteSeat`), without yielding; answers its path */
  writeNote(seat: string, sessionId: string, text: string): string
  /** What a session's handoff note takes on disk */
  noteBytes(seat: string, sessionId: string): Promise<number>
  /** The Assistant's handoff_session: the session it names, if its seat may act on it (`seatTarget`), handed off by `handoffFlow` */
  handoffSession(callerId: string, spec: { sessionId: string; tool?: ToolName; instructions?: string }, signal?: AbortSignal): Promise<HandoffResult>
}

/** What the module is built from: the sessions' members it reaches, read when used */
export type HandoffDeps = {
  readonly modules: () => SessionsModules
  readonly host: HandoffFlowHost & HandoffNotesHost & HandoffChildrenHost & {
    /** The session an Assistant names, if its seat may act on it (the assistant module's `target`) */
    seatTarget(callerId: string, sessionId: string): { ok: true; target: SessionInfo } | { ok: false; refused: HandoffRefused }
  }
}
