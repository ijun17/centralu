import { HandoffChildren } from './handoff-children.js'
import { HandoffFlow } from './handoff-flow.js'
import { loggedHandoffRefusal } from './handoff-refusal.js'
import { handoffNoteBytes, writeHandoffNoteSync } from './handoff-note-files.js'
import { HandoffNotes } from './handoff-notes.js'
import type { HandoffDeps, SessionHandoff } from './port.js'

export type { HandoffDeps, SessionHandoff } from './port.js'
export { DECLARATIONS } from './rpc.js'

export function wire(deps: HandoffDeps): SessionHandoff {
  const handoffChildren = new HandoffChildren(deps.host, deps.own, deps.modules)
  const handoffFlow = new HandoffFlow(deps.host, deps.own, deps.modules, handoffChildren)
  return {
    handoffFlow,
    handoffNotes: new HandoffNotes(deps.host, deps.own),
    handoffChildren,
    writeNote: writeHandoffNoteSync,
    noteBytes: handoffNoteBytes,
    handoffSession: async (callerId, spec) => {
      const t = deps.own().assistantSlot.target(callerId, spec.sessionId)
      if (!t.ok) return loggedHandoffRefusal(callerId, spec.sessionId, t.refused)
      const linked = t.target.machine ? deps.host.linkedReader() : null
      const opts = { ...(spec.tool ? { tool: spec.tool } : {}), ...(spec.instructions ? { instructions: spec.instructions } : {}) }
      return linked ? handoffFlow.across(linked, callerId, t.target, opts) : handoffFlow.handoff(callerId, t.target, opts)
    },
  }
}
