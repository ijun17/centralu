import type { ToolName } from '@cc/protocol'
import type { HandoffRefused, HandoffResult } from './handoff-refusal.js'
export type { HandoffRefused }
import type { HandoffChildren, HandoffChildrenHost, HandoffChildrenOwn } from './handoff-children.js'
import type { HandoffFlow, HandoffFlowHost, HandoffFlowOwn } from './handoff-flow.js'
import type { HandoffNotes, HandoffNotesHost, HandoffNotesOwn } from './handoff-notes.js'
import type { SessionAssistant } from '../sub-modules.js'
import type { HostValues } from '../session-core.js'
import type { SessionsModules } from '../other-modules.js'

export type SessionHandoff = {
  readonly handoffFlow: Pick<HandoffFlow, 'handoff' | 'forHubsAssistant' | 'forWindow' | 'resetAssistant' | 'finishAssistantReplace'>
  readonly handoffNotes: Pick<HandoffNotes, 'exportHandoffRecord' | 'handoffHeir' | 'sweepOrphanHandoffNotes'>
  readonly handoffChildren: Pick<HandoffChildren, 'moveChildren' | 'carriedApps'>
  writeNote(seat: string, sessionId: string, text: string): string
  noteBytes(seat: string, sessionId: string): Promise<number>
  handoffSession(callerId: string, spec: { sessionId: string; tool?: ToolName; instructions?: string }): Promise<HandoffResult>
}

export type HandoffDeps = {
  readonly modules: () => SessionsModules
  readonly host: HandoffFlowHost & HandoffNotesHost & HandoffChildrenHost & Pick<HostValues, 'linkedReader'>
  readonly own: () => HandoffFlowOwn & HandoffNotesOwn & HandoffChildrenOwn & { readonly assistantSlot: Pick<SessionAssistant, 'target'> }
}
