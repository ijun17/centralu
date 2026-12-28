import type { AskChange } from '../change-card.js'
import type { HostCards, HostCardsHost, HostCardsOwn } from './host-cards.js'

export type { HostAsk, HostAskAnswer } from './host-cards.js'

export type SessionCards = {
  readonly askChange: AskChange
  readonly hostCards: Pick<HostCards, 'askHost' | 'answerHostAsk' | 'endHostAsks' | 'watchRaised' | 'queued' | 'raiseNext' | 'waiting'>
}

export type CardsDeps = { readonly host: HostCardsHost; readonly own: () => HostCardsOwn }
