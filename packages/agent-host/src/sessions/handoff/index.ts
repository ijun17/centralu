import { HandoffChildren } from './handoff-children.js'
import { HandoffFlow, loggedHandoffRefusal } from './handoff-flow.js'
import { handoffNoteBytes, writeHandoffNoteSync } from './handoff-note-files.js'
import { HandoffNotes } from './handoff-notes.js'
import type { HandoffDeps, SessionHandoff } from './port.js'

export type { HandoffDeps, SessionHandoff } from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The handoff, built once for the host (docs/architecture.md §2) */
export function wire(deps: HandoffDeps): SessionHandoff {
  return {
    handoffFlow: new HandoffFlow(deps.host),
    handoffNotes: new HandoffNotes(deps.host),
    handoffChildren: new HandoffChildren(deps.host),
    writeNote: writeHandoffNoteSync,
    noteBytes: handoffNoteBytes,
    refused: loggedHandoffRefusal,
  }
}
