import type { HostAskAnswer } from './cards/index.js'

/** Who raises a change card: the session's host cards (`HostCards.askHost`), or a host request's own for the limited credential */
export type ChangeAsker = {
  askHost(sessionId: string, detail: { kind: 'other'; about: string; raw: string }, signal?: AbortSignal): Promise<HostAskAnswer>
}

/**
 * A card for a change an agent asked for (`about` names it): allow or deny only, raised under auto too. What the caller
 * reads when it is not allowed: the person's Deny, or a withdrawal before an answer. Once allowed, what runs is the state
 * then: nothing the card showed is read again (owner 12-05, design "checked once")
 */
export type ChangeCard = { sessionId: string; about: string; question: string; signal?: AbortSignal | undefined; refusals: { denied: string; withdrawn: string } }

const changeDetail = (card: ChangeCard) => ({ kind: 'other' as const, about: card.about, raw: card.question })

function changeRefusal(decision: HostAskAnswer, card: ChangeCard): string | null {
  if (decision === 'deny') return card.refusals.denied
  return decision === null ? card.refusals.withdrawn : null
}

/** The change card as a flow outside the core is handed it (the assembly builds it over the cards' `askHost`) */
export type AskChange = (card: ChangeCard) => Promise<string | null>

/** The change card: null once allowed, else the refusal the caller reads */
export const askChange = async (cards: ChangeAsker, card: ChangeCard): Promise<string | null> =>
  changeRefusal(await cards.askHost(card.sessionId, changeDetail(card), card.signal), card)
