import type { SessionEvents } from '../port.js'
import type { SessionAccess } from '../session-access.js'
import { randomUUID } from 'node:crypto'
import type { ApprovalDecision, ApprovalDetail, NormalizedEvent, PresetAction } from '@cc/protocol'
import { isCentraluApply, sessionOnlyAlways } from '@cc/protocol'
import type { SessionCore } from '../session-core.js'

export type HostAsk = {
  requestId: string
  sessionId: string
  detail: Extract<ApprovalDetail, { kind: 'project_create' | 'project_add' | 'centralu_update' | 'other' }>
  resolve: (d: HostAskAnswer) => void
}

export type HostAskAnswer = 'allow' | 'always' | 'deny' | null

export type HostCardsHost = Pick<SessionCore, 'meta'>

export type HostCardsOwn = {
  readonly access: Pick<SessionAccess, 'presetAsks'>
  readonly events: Pick<SessionEvents, 'onEvent'>
}

export class HostCards {
  constructor(
    private readonly host: HostCardsHost,
    private readonly own: () => HostCardsOwn,
  ) {}

  private readonly hostAsks = new Map<string, HostAsk>()

  waiting: Extract<NormalizedEvent, { type: 'approval_request' }>[] = []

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
    card: { requestId?: string; log?: string; action?: PresetAction; risky?: boolean } = {},
  ): Promise<HostAskAnswer> {
    if (signal?.aborted) return Promise.resolve(null)
    if (card.action && !this.own().access.presetAsks(sessionId, card.action, card.risky ?? true, card.log ?? detail.kind)) return Promise.resolve('allow')
    return new Promise<HostAskAnswer>((resolve) => {
      if (signal?.aborted) return resolve(null)
      const requestId = card.requestId ?? `${detail.kind === 'centralu_update' || isCentraluApply(detail) ? 'up' : 'mk'}-${randomUUID()}`
      const ask: HostAsk = { requestId, sessionId, detail, resolve }
      this.hostAsks.set(requestId, ask)
      signal?.addEventListener('abort', () => this.withdrawHostAsk(requestId), { once: true })
      this.own().events.onEvent({ type: 'approval_request', sessionId, requestId, detail })
      for (const fn of [...(this.raisedWatchers.get(sessionId) ?? [])]) fn()
    })
  }

  withdrawHostAsk(requestId: string): void {
    const ask = this.hostAsks.get(requestId)
    if (ask) this.closeAsk(ask, 'deny', null)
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
      this.leavesQueue(ask)
      ask.resolve(null)
    }
  }

  private closeAsk(ask: HostAsk, emitted: ApprovalDecision, answer: HostAskAnswer): void {
    this.hostAsks.delete(ask.requestId)
    this.own().events.onEvent({ type: 'approval_resolved', sessionId: ask.sessionId, requestId: ask.requestId, decision: emitted })
    ask.resolve(answer)
  }

  queued(e: NormalizedEvent): boolean {
    if (e.type === 'approval_resolved') return this.leavesQueue(e)
    if (e.type !== 'approval_request') return false
    const standing = this.host.meta.get(e.sessionId)?.pendingApproval
    if (!standing || standing.requestId === e.requestId) return false
    this.waiting.push(e)
    return true
  }

  private leavesQueue(card: { sessionId: string; requestId: string }): boolean {
    const before = this.waiting.length
    this.waiting = this.waiting.filter((w) => w.sessionId !== card.sessionId || w.requestId !== card.requestId)
    return this.waiting.length < before
  }

  raiseNext(sessionId: string): void {
    const next = this.waiting.find((w) => w.sessionId === sessionId)
    if (!next || this.host.meta.get(sessionId)?.pendingApproval) return
    this.leavesQueue(next)
    this.own().events.onEvent(next)
  }
}
