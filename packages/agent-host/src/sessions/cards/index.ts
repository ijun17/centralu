import { ApprovalRules } from './approval-rules.js'
import { appSettingRests, CardRests } from './card-rest.js'
import { HostCards } from './host-cards.js'
import type { CardsDeps, SessionCards } from './port.js'

export type { CardsDeps, HostAsk, HostAskAnswer, HostCardsHost, SessionCards } from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The cards and the remembered approvals, built once for the host (docs/architecture.md §2) */
export function wire(deps: CardsDeps): SessionCards {
  return {
    hostCards: new HostCards(deps.host),
    cardRests: new CardRests(appSettingRests(deps.host.store.settings)),
    approvalRules: new ApprovalRules(deps.host),
  }
}
