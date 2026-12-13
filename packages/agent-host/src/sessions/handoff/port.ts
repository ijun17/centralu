import type { SessionInfo, ToolName } from '@cc/protocol'
import type { HandoffRefused, HandoffResult } from './handoff-refusal.js'
export type { HandoffRefused }
import type { HandoffChildren, HandoffChildrenHost } from './handoff-children.js'
import type { HandoffFlow, HandoffFlowHost } from './handoff-flow.js'
import type { HandoffNotes, HandoffNotesHost } from './handoff-notes.js'
import type { SessionsModules } from '../other-modules.js'

export type SessionHandoff = {
  readonly handoffFlow: Pick<HandoffFlow, 'handoff' | 'forWindow' | 'resetAssistant' | 'finishAssistantReplace'>
  readonly handoffNotes: Pick<HandoffNotes, 'exportHandoffRecord' | 'handoffHeir' | 'handoffReadDirs' | 'sweepOrphanHandoffNotes'>
  readonly handoffChildren: Pick<HandoffChildren, 'moveChildren' | 'carriedApps'>
  writeNote(seat: string, sessionId: string, text: string): string
  noteBytes(seat: string, sessionId: string): Promise<number>
  handoffSession(callerId: string, spec: { sessionId: string; tool?: ToolName; instructions?: string }, signal?: AbortSignal): Promise<HandoffResult>
}

export type HandoffDeps = {
  readonly modules: () => SessionsModules
  readonly host: HandoffFlowHost & HandoffNotesHost & HandoffChildrenHost & {
    seatTarget(callerId: string, sessionId: string): { ok: true; target: SessionInfo } | { ok: false; refused: HandoffRefused }
  }
}
