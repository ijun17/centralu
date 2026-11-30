import type { SessionInfo } from '@cc/protocol'
import { errorMessage } from '@cc/protocol'
import type { RoleName } from '../apps/contract.js'
import type { RoutedCard } from '../adapters/contract.js'
import { cardHandle, cardNotice } from './delegated-cards.js'
import type { DelegationHost } from './delegation-flow.js'
import type { CardHooks } from '../mail/card-notices.js'

/**
 * What the cards reach of the session manager (#428), typed as the manager declares each member. The manager builds it with getters for its fields
 * (`SessionManager.parts`), so each is read when used, never kept.
 */
export type RoutedCardsHost = Pick<DelegationHost, 'children' | 'deliver' | 'meta' | 'nameOf'> & {
  /** The tool bundle a session receives (tool-profiles.ts), null for none */
  roleOf: (sessionId: string) => RoleName | null
  /** Whether a session is an agent an app stood up (M4 D-1) is asked of the app wiring (`SessionAppWiring.isAppAgentSession`) */
  readonly apps: { isAppAgentSession(m: Pick<SessionInfo, 'id' | 'kind' | 'projectId' | 'appId'>): boolean }
  /** The givers of a session's open work and the notices of its cards (docs/plans/mailbox.md §10.6.4) */
  readonly mail: { readonly cards: CardHooks; canReadMail(sessionId: string): boolean }
}

/**
 * The cards a session raises, as the sessions whose work it has open hear of them (docs/plans/mailbox.md §10.6.4, #1948 step 4): a turn belongs
 * to no one, so every giver of its open work hears of a card once and can read it, but only the person answers it (#2633). A giver that needs
 * a child's question settled answers the child's mail, or asks the person; a card is never routed to it for an answer. The pure parts are
 * delegated-cards.ts.
 */
export class RoutedCards {
  constructor(private readonly host: RoutedCardsHost) {}

  /** The givers' waits on a session, woken by a card they may read (#676): session -> wakers, each for one giver */
  private readonly cardWakers = new Map<string, Set<{ callerId: string; wake: () => void }>>()

  /** The cards standing in a session that `callerId` reads as a giver of its open work; none for anyone else */
  routedCards(sessionId: string, callerId: string): RoutedCard[] {
    const m = this.host.meta.get(sessionId)
    if (!m || !this.host.mail.cards.givers(sessionId).includes(callerId)) return []
    const turn = String(this.host.mail.cards.turn(sessionId))
    const cards: RoutedCard[] = m.pendingQuestions.map((q) => ({ card: cardHandle(turn, q.requestId, q.questions), requestId: q.requestId, kind: 'question' as const, questions: q.questions }))
    const a = m.pendingApproval
    if (a) cards.push({ card: cardHandle(turn, a.requestId, a.detail), requestId: a.requestId, kind: 'approval', detail: a.detail })
    return cards
  }

  /**
   * A card came up in a session (#676): every giver of its open work is told once that the session waits on the person (the notice's key is the
   * card's handle, so a card a kept CLI raises again is not told twice). A wait of the giver's on the session returns it (`untilCard`) and the
   * notice is written read; otherwise it is mail
   */
  routeCard(sessionId: string, requestId: string, kind: 'question' | 'approval'): void {
    let givers: string[] = []
    try {
      givers = this.host.mail.cards.givers(sessionId)
    } catch (e) {
      console.error(`[mail] could not read the givers of a card in ${sessionId.slice(0, 8)} (${errorMessage(e)})`)
    }
    // Each giver on its own: one that cannot be told leaves the others told
    for (const giverId of givers) {
      try {
        const card = this.routedCards(sessionId, giverId).find((c) => c.requestId === requestId)
        const wakers = [...(this.cardWakers.get(sessionId) ?? [])].filter((w) => w.callerId === giverId)
        const mailless = !this.host.mail.canReadMail(giverId)
        const text = cardNotice(kind, sessionId)
        if (!card || !this.host.mail.cards.tell(giverId, { session: sessionId, requestId, handle: card.card, kind }, text, wakers.length > 0 || mailless)) continue
        for (const waker of wakers) waker.wake()
        // A seat that cannot read mail (an older build's coordinator, a builder) is told in its conversation, as before mail
        if (!wakers.length && mailless) void this.host.deliver(giverId, text, undefined, { sessionId, name: this.host.nameOf(sessionId) }, true, undefined, 'inline', (h, _input, inputId) => h.send(text, inputId ? { id: inputId } : undefined)).catch(() => {})
      } catch (e) {
        console.error(`[mail] could not tell ${giverId.slice(0, 8)} of a card in ${sessionId.slice(0, 8)} (${errorMessage(e)})`)
      }
    }
  }

  /** A session's cards changed (one was answered, its turn ended or stopped): the notices of its cards that no longer stand and were not given yet go */
  cardsEnded(sessionId: string): void {
    try {
      this.host.mail.cards.ended(sessionId)
    } catch (e) {
      console.error(`[mail] could not take back a card's notice in ${sessionId.slice(0, 8)} (${errorMessage(e)})`)
    }
  }

  /** Resolves when a card the giver reads comes up in the session (#676); `done` takes the waker down */
  untilCard(sessionId: string, callerId: string): { asked: Promise<'asked'>; done(): void } {
    let waker!: { callerId: string; wake: () => void }
    const asked = new Promise<'asked'>((resolve) => {
      waker = { callerId, wake: () => resolve('asked') }
    })
    const set = this.cardWakers.get(sessionId) ?? new Set()
    set.add(waker)
    this.cardWakers.set(sessionId, set)
    return {
      asked,
      done: () => {
        set.delete(waker)
        if (set.size === 0 && this.cardWakers.get(sessionId) === set) this.cardWakers.delete(sessionId)
      },
    }
  }
}
