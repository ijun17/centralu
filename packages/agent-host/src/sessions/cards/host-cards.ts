import { randomUUID } from 'node:crypto'
import type {
  ApprovalDecision,
  ApprovalDetail,
  NormalizedEvent,
  PresetAction,
  SessionInfo,
  SessionState,
} from '@cc/protocol'
import { isCentraluApply, sessionOnlyAlways } from '@cc/protocol'
import type { SessionHandle } from '../../adapters/contract.js'
import type { Store } from '../../dev-services/store.js'
import { inTurn } from '../../idle.js'
import type { SessionCore } from '../session-core.js'

/** A card the host raised in a session's approval slot (M4 D-4, #371), which `HostCards` keeps until it closes */
export type HostAsk = {
  requestId: string
  sessionId: string
  detail: Extract<ApprovalDetail, { kind: 'project_create' | 'project_add' | 'agent_start' | 'centralu_update' | 'other' }>
  shown: boolean
  /** The state the session rested in when the card was raised between turns (#673), to return to once it closes */
  restState?: SessionState
  resolve: (d: HostAskAnswer) => void
}

/** The answer to a card the host raised: the three of an approval, or null when it was withdrawn unanswered */
export type HostAskAnswer = 'allow' | 'always' | 'deny' | null

/** What the host cards reach of the sessions (#428), built with getters so each is read when used */
export type HostCardsHost = {
  applyStateHint: (e: NormalizedEvent, m: SessionInfo) => void
  /** A state the host states itself: applied, stored, broadcast, and the mail delivery told (it may take mail now) */
  settleState: (m: SessionInfo, change: Extract<NormalizedEvent, { type: 'state_change' }>) => void
  /** Whether `action` raises a card for this session's preset (`PRESET_ASKS`); one let through is logged when `log` is given */
  presetAsks: (sessionId: string, action: PresetAction, risky: boolean, log?: string) => boolean
  readonly emit: (e: NormalizedEvent) => void
  readonly meta: SessionCore['meta']
  onEvent: (raw: NormalizedEvent, from?: SessionHandle | null) => void
  readonly store: Store
}

/**
 * The cards the host raises in a session's approval slot (#428): a project reaching another (#371), a start_agent request
 * (#673), an update (#665). They share the slot with the adapter's card and are answered here, never by the adapter
 */
export class HostCards {
  constructor(private readonly host: HostCardsHost) {}

  /** requestId -> question; raised once the adapter's card in the same slot closes (`raiseHostAsks`), answered here and never by the adapter */
  private readonly hostAsks = new Map<string, HostAsk>()

  /**
   * Request id -> session id of an approval response that reached the adapter (#158): a second response to it (a double
   * press, two windows) is left alone, not read as a swapped process that would record an allowed command as denied.
   * Evicted oldest first
   */
  readonly answeredApprovals = new Map<string, string>()

  /** Per session, who is told when a card is raised there (`watchRaised`) */
  private readonly raisedWatchers = new Map<string, Set<() => void>>()

  /**
   * Tells `fn` each time a card is raised in this session, until the returned function is called: a centralu command that
   * raised one answers at once and its outcome comes later (design §4 ⑤ `asked`, §12 "카드 답 알림")
   */
  watchRaised(sessionId: string, fn: () => void): () => void {
    const set = this.raisedWatchers.get(sessionId) ?? new Set()
    set.add(fn)
    this.raisedWatchers.set(sessionId, set)
    return () => {
      set.delete(fn)
      if (!set.size) this.raisedWatchers.delete(sessionId)
    }
  }

  /**
   * Raises a host card, withdrawn if the signal fires. With `action` the card stands only when the session's preset asks
   * about it (`PRESET_ASKS`, `risky` as its row reads it), else the call is allowed and logged as `log`; without one it
   * stands under every preset. `requestId` is given when the caller tracks the card itself (#673); `shown` raises one the
   * conversation already records (a request carried over from the previous host) without recording it again
   */
  askHost(
    sessionId: string,
    detail: HostAsk['detail'],
    signal?: AbortSignal,
    card: { requestId?: string; shown?: boolean; log?: string; action?: PresetAction; risky?: boolean } = {},
  ): Promise<HostAskAnswer> {
    if (signal?.aborted) return Promise.resolve(null)
    if (card.action && !this.host.presetAsks(sessionId, card.action, card.risky ?? true, card.log ?? detail.kind)) return Promise.resolve('allow')
    return new Promise<HostAskAnswer>((resolve) => {
      if (signal?.aborted) return resolve(null)
      const requestId = card.requestId ?? `${detail.kind === 'agent_start' ? 'ag' : detail.kind === 'centralu_update' || isCentraluApply(detail) ? 'up' : 'mk'}-${randomUUID()}`
      const ask: HostAsk = { requestId, sessionId, detail, shown: card.shown ?? false, resolve }
      this.hostAsks.set(requestId, ask)
      // An unanswerable card is never left behind
      signal?.addEventListener('abort', () => this.withdrawHostAsk(requestId), { once: true })
      this.raiseHostAsks(sessionId)
      for (const fn of [...(this.raisedWatchers.get(sessionId) ?? [])]) fn()
    })
  }

  /** A card the host raised closes unanswered: out of the session's slot, and whatever waits on it hears no answer */
  withdrawHostAsk(requestId: string): void {
    const ask = this.hostAsks.get(requestId)
    if (ask) this.closeAsk(ask, 'deny', null)
  }

  /** Whether this request is a card the host raised and has not closed */
  isHostAsk(requestId: string): boolean {
    return this.hostAsks.has(requestId)
  }

  /**
   * The person's answer to a card the host raised in this session (#371), closed here since the adapter never heard of it; false
   * when the request is no such card. A new project (#515) has nothing to remember, so "always" makes this one as allow does;
   * an update, an apply and a handoff (#694) keep theirs for the asking session
   */
  answerHostAsk(sessionId: string, requestId: string, decision: ApprovalDecision): boolean {
    const ask = this.hostAsks.get(requestId)
    if (!ask || ask.sessionId !== sessionId) return false
    const answer = !sessionOnlyAlways(ask.detail) && decision === 'always' ? 'allow' : decision
    this.closeAsk(ask, answer, answer)
    return true
  }

  /**
   * Ends the cards the host raised in a session archived now, or in every session as the host leaves: whatever waits on one hears
   * no answer, and nothing is emitted, as no slot is left to close
   */
  endHostAsks(sessionId?: string): void {
    for (const ask of [...this.hostAsks.values()]) {
      if (sessionId !== undefined && ask.sessionId !== sessionId) continue
      this.hostAsks.delete(ask.requestId)
      ask.resolve(null)
    }
  }

  /**
   * Closes a card the host raised, the one way every path does (#428): the person's answer, a withdrawal and an aborted call. A
   * card standing in its session's slot leaves it, back into the rest it was raised from between turns (`restAfterCard`), and
   * `emitted` is the decision its `approval_resolved` records. One path for all of them: an aborted call that skipped the rest
   * left a session stopped while a card raised between turns stood `waiting_approval` with no card, which no turn would ever
   * end. `answer` is what the caller waiting on the card hears. A withdrawal closes only a card that stands; the person's
   * answer is recorded either way.
   */
  private closeAsk(ask: HostAsk, emitted: ApprovalDecision, answer: HostAskAnswer): void {
    this.hostAsks.delete(ask.requestId)
    const standing = this.host.meta.get(ask.sessionId)?.pendingApproval?.requestId === ask.requestId
    if (standing) this.restAfterCard(ask)
    if (standing || answer !== null) {
      this.host.onEvent({ type: 'approval_resolved', sessionId: ask.sessionId, requestId: ask.requestId, decision: emitted })
    }
    ask.resolve(answer)
  }

  /**
   * If this session's card slot is empty, raises one waiting capability question (M4 D-4). A
   * session's approval card is one at a time (`pendingApproval`), so while an adapter's own card is
   * showing, this waits, and raises once that one closes. If an adapter's card had been hiding ours
   * and then closes, ours is raised **again** — but without recording it a second time (so the
   * conversation never ends up with the same card as two separate lines).
   */
  raiseHostAsks(sessionId: string): void {
    this.raiseNext(sessionId)
  }

  private raiseNext(sessionId: string): void {
    const m = this.host.meta.get(sessionId)
    if (!m || m.pendingApproval) return
    const next = [...this.hostAsks.values()].find((a) => a.sessionId === sessionId)
    if (!next) return
    const e = { type: 'approval_request' as const, sessionId, requestId: next.requestId, detail: next.detail }
    /*
     * Raised again between turns (#673: a start_agent card that outlived its call, or one the previous host left): its
     * answer returns the session to this. A first raise is always inside the tool call that asks
     */
    next.restState = next.shown && !inTurn(m.state) ? m.state : undefined
    if (!next.shown) {
      next.shown = true
      this.host.onEvent(e)
      return
    }
    this.host.applyStateHint(e, m)
    this.host.store.sessions.upsertSession(m)
    this.host.emit(e)
  }

  /**
   * A host card raised between turns closes back into that rest (#673), not into "working": no tool call is waiting on
   * it, so nothing would ever end that turn. Set before the card's `approval_resolved`, which then changes no state, and
   * without `onEvent`, since no turn ended (no report, no deferred restart).
   */
  restAfterCard(ask: HostAsk): void {
    const m = this.host.meta.get(ask.sessionId)
    if (!ask.restState || m?.pendingApproval?.requestId !== ask.requestId) return
    // Through the sessions module's settleState: mail that waited while the card stood goes in once it closes
    this.host.settleState(m, { type: 'state_change', sessionId: ask.sessionId, state: ask.restState })
  }

}
