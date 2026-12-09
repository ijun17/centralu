import type { AssistantDeps, SessionAssistant } from './port.js'
import { AssistantSlot } from './assistant-slot.js'

export type { AssistantDeps, AssistantSeatHost, AssistantSlotHost, SessionAssistant } from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The app's one Assistant, built once for the host (docs/architecture.md §2) */
export function wire(deps: AssistantDeps): SessionAssistant {
  return new AssistantSlot(deps.host, deps.modules)
}
