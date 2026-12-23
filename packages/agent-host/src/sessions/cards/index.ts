import { askChange } from '../change-card.js'
import { ApprovalRules } from './approval-rules.js'
import { appSettingRests, CardRests } from './card-rest.js'
import { HostCards } from './host-cards.js'
import type { CardsDeps, SessionCards } from './port.js'

export type { CardsDeps, HostAsk, HostAskAnswer, HostCardsHost, SessionCards } from './port.js'
export { DECLARATIONS } from './rpc.js'

export function wire(deps: CardsDeps): SessionCards {
  const hostCards = new HostCards(deps.host, deps.own)
  return {
    askChange: (card) => askChange(hostCards, card),
    hostCards,
    cardRests: new CardRests(appSettingRests(deps.host.store.settings)),
    approvalRules: new ApprovalRules(deps.host),
  }
}
