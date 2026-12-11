import { HandoffChildren } from './handoff-children.js'
import { HandoffFlow } from './handoff-flow.js'
import { loggedHandoffRefusal } from './handoff-refusal.js'
import { handoffNoteBytes, writeHandoffNoteSync } from './handoff-note-files.js'
import { HandoffNotes } from './handoff-notes.js'
import type { HandoffDeps, SessionHandoff } from './port.js'

export type { HandoffDeps, SessionHandoff } from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The handoff, built once for the host (docs/architecture.md §2) */
export function wire(deps: HandoffDeps): SessionHandoff {
  const handoffChildren = new HandoffChildren(deps.host, deps.modules)
  const handoffFlow = new HandoffFlow(deps.host, deps.modules, handoffChildren)
  return {
    handoffFlow,
    handoffNotes: new HandoffNotes(deps.host),
    handoffChildren,
    writeNote: writeHandoffNoteSync,
    noteBytes: handoffNoteBytes,
    handoffSession: async (callerId, spec, signal) => {
      const t = deps.host.seatTarget(callerId, spec.sessionId)
      if (!t.ok) return loggedHandoffRefusal(callerId, spec.sessionId, t.refused)
      return handoffFlow.handoff(callerId, t.target, { ...(spec.tool ? { tool: spec.tool } : {}), ...(spec.instructions ? { instructions: spec.instructions } : {}) }, signal)
    },
  }
}
