import type { SessionInfo } from '@cc/protocol'
import type { RoleName } from '../apps/contract.js'
import type { RoutedCard } from '../adapters/contract.js'
import { cardHandle } from './delegated-cards.js'
import type { DelegationHost } from './delegation-flow.js'

/**
 * What the cards reach of the session manager (#428), typed as the manager declares each member. The manager builds it with getters for its fields
 * (`SessionManager.parts`), so each is read when used, never kept.
 */
export type RoutedCardsHost = Pick<DelegationHost, 'children' | 'deliver' | 'meta' | 'nameOf'> & {
  /** The tool bundle a session receives (tool-profiles.ts), null for none */
  roleOf: (sessionId: string) => RoleName | null
  /** Whether a session is an agent an app stood up (M4 D-1) is asked of the app wiring (`SessionAppWiring.isAppAgentSession`) */
  readonly apps: { isAppAgentSession(m: Pick<SessionInfo, 'id' | 'kind' | 'projectId' | 'appId'>): boolean }
}

/**
 * The cards a session raises, as the session that started it reads them (#676): it sees a card standing in its child and a wait of its on the
 * child returns when one comes up, but only the person answers a card (#2633). The pure parts are delegated-cards.ts.
 */
export class RoutedCards {
  constructor(private readonly host: RoutedCardsHost) {}

  /** The starters' waits on a session, woken by a card they may read (#676): session -> wakers, each for one starter */
  private readonly cardWakers = new Map<string, Set<{ callerId: string; wake: () => void }>>()

  /** The cards standing in a session that `callerId` started; none for anyone else */
  routedCards(sessionId: string, callerId: string): RoutedCard[] {
    const m = this.host.meta.get(sessionId)
    if (!m || m.askedBy !== callerId) return []
    const turn = String(m.lastSeq)
    const cards: RoutedCard[] = m.pendingQuestions.map((q) => ({ card: cardHandle(turn, q.requestId, q.questions), requestId: q.requestId, kind: 'question' as const, questions: q.questions }))
    const a = m.pendingApproval
    if (a) cards.push({ card: cardHandle(turn, a.requestId, a.detail), requestId: a.requestId, kind: 'approval', detail: a.detail })
    return cards
  }

  /** A card came up in a session (#676): a wait of its starter's on it returns */
  routeCard(sessionId: string): void {
    for (const waker of this.cardWakers.get(sessionId) ?? []) waker.wake()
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
