import type { HostAskAnswer } from './cards/index.js'

export type ChangeAsker = {
  askHost(sessionId: string, detail: { kind: 'other'; about: string; raw: string }, signal?: AbortSignal): Promise<HostAskAnswer>
}

export type ChangeCard = { sessionId: string; about: string; question: string; signal?: AbortSignal | undefined; refusals: { denied: string; withdrawn: string } }

const changeDetail = (card: ChangeCard) => ({ kind: 'other' as const, about: card.about, raw: card.question })

function changeRefusal(decision: HostAskAnswer, card: ChangeCard): string | null {
  if (decision === 'deny') return card.refusals.denied
  return decision === null ? card.refusals.withdrawn : null
}

export type AskChange = (card: ChangeCard) => Promise<string | null>

export const askChange = async (cards: ChangeAsker, card: ChangeCard): Promise<string | null> =>
  changeRefusal(await cards.askHost(card.sessionId, changeDetail(card), card.signal), card)
