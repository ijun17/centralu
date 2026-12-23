import type { AssistantDeps, SessionAssistant } from './port.js'
import { AssistantSlot } from './assistant-slot.js'

export type { AssistantDeps, AssistantSeatHost, AssistantSlotHost, SessionAssistant } from './port.js'
export { DECLARATIONS } from './rpc.js'

export function wire(deps: AssistantDeps): SessionAssistant {
  return new AssistantSlot(deps.host, deps.own, deps.modules)
}
