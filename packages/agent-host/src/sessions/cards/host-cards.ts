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

export type HostAsk = {
  requestId: string
  sessionId: string
  detail: Extract<ApprovalDetail, { kind: 'project_create' | 'project_add' | 'centralu_update' | 'other' }>
  shown: boolean
  restState?: SessionState
  resolve: (d: HostAskAnswer) => void
}

export type HostAskAnswer = 'allow' | 'always' | 'deny' | null

export type HostCardsHost = {
  applyStateHint: (e: NormalizedEvent, m: SessionInfo) => void
  settleState: (m: SessionInfo, change: Extract<NormalizedEvent, { type: 'state_change' }>) => void
  presetAsks: (sessionId: string, action: PresetAction, risky: boolean, log?: string) => boolean
  readonly emit: (e: NormalizedEvent) => void
  readonly meta: SessionCore['meta']
  onEvent: (raw: NormalizedEvent, from?: SessionHandle | null) => void
  readonly store: Store
}

export class HostCards {
  constructor(private readonly host: HostCardsHost) {}

  private readonly hostAsks = new Map<string, HostAsk>()

  readonly answeredApprovals = new Map<string, string>()

  private readonly raisedWatchers = new Map<string, Set<() => void>>()

  watchRaised(sessionId: string, fn: () => void): () => void {
    const set = this.raisedWatchers.get(sessionId) ?? new Set()
    set.add(fn)
    this.raisedWatchers.set(sessionId, set)
    return () => {
      set.delete(fn)
      if (!set.size) this.raisedWatchers.delete(sessionId)
    }
  }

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
      const requestId = card.requestId ?? `${detail.kind === 'centralu_update' || isCentraluApply(detail) ? 'up' : 'mk'}-${randomUUID()}`
      const ask: HostAsk = { requestId, sessionId, detail, shown: card.shown ?? false, resolve }
      this.hostAsks.set(requestId, ask)
      signal?.addEventListener('abort', () => this.withdrawHostAsk(requestId), { once: true })
      this.raiseHostAsks(sessionId)
      for (const fn of [...(this.raisedWatchers.get(sessionId) ?? [])]) fn()
    })
  }

  withdrawHostAsk(requestId: string): void {
    const ask = this.hostAsks.get(requestId)
    if (ask) this.closeAsk(ask, 'deny', null)
  }

  isHostAsk(requestId: string): boolean {
    return this.hostAsks.has(requestId)
  }

  answerHostAsk(sessionId: string, requestId: string, decision: ApprovalDecision): boolean {
    const ask = this.hostAsks.get(requestId)
    if (!ask || ask.sessionId !== sessionId) return false
    const answer = !sessionOnlyAlways(ask.detail) && decision === 'always' ? 'allow' : decision
    this.closeAsk(ask, answer, answer)
    return true
  }

  endHostAsks(sessionId?: string): void {
    for (const ask of [...this.hostAsks.values()]) {
      if (sessionId !== undefined && ask.sessionId !== sessionId) continue
      this.hostAsks.delete(ask.requestId)
      ask.resolve(null)
    }
  }

  private closeAsk(ask: HostAsk, emitted: ApprovalDecision, answer: HostAskAnswer): void {
    this.hostAsks.delete(ask.requestId)
    const standing = this.host.meta.get(ask.sessionId)?.pendingApproval?.requestId === ask.requestId
    if (standing) this.restAfterCard(ask)
    if (standing || answer !== null) {
      this.host.onEvent({ type: 'approval_resolved', sessionId: ask.sessionId, requestId: ask.requestId, decision: emitted })
    }
    ask.resolve(answer)
  }

  raiseHostAsks(sessionId: string): void {
    this.raiseNext(sessionId)
  }

  private raiseNext(sessionId: string): void {
    const m = this.host.meta.get(sessionId)
    if (!m || m.pendingApproval) return
    const next = [...this.hostAsks.values()].find((a) => a.sessionId === sessionId)
    if (!next) return
    const e = { type: 'approval_request' as const, sessionId, requestId: next.requestId, detail: next.detail }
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

  restAfterCard(ask: HostAsk): void {
    const m = this.host.meta.get(ask.sessionId)
    if (!ask.restState || m?.pendingApproval?.requestId !== ask.requestId) return
    this.host.settleState(m, { type: 'state_change', sessionId: ask.sessionId, state: ask.restState })
  }

}
