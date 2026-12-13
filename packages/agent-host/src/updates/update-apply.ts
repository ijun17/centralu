import { randomUUID } from 'node:crypto'
import { applyVerdict, type NormalizedEvent, type RpcParams, type UpdateStatus } from '@cc/protocol'

export type ApplyProbe =
  | { ready: true; requestId: string; ticket: string; client: number; version?: string }
  | { ready: false; error: string }

export type ApplyOutcome = { ok: true; version?: string } | { ok: false; error: string }

const ANSWER_MS = 5_000
const OUTCOME_MS = 20_000
const GONE_GRACE_MS = 5_000

export const NO_WINDOW =
  'No Centralu window is open, so nothing was relaunched. The installed build starts the next time the person opens Centralu.'
export const WINDOW_GONE =
  'The window that was told to relaunch went away before it said it was relaunching, so whether it relaunched is not known. Look at Centralu.'
export const NO_ANSWER =
  'No Centralu window answered. A window of an older build cannot apply an update for an agent: ask the person to click Apply now on the update line.'

type Probe = {
  requestId: string
  answered: Set<number>
  reasons: string[]
  finish: (p: ApplyProbe) => void
}

type Go = {
  requestId: string
  ticket: string
  client: number
  started: boolean
  version?: string
  grace?: ReturnType<typeof setTimeout>
  finish: (o: ApplyOutcome) => void
}

export class UpdateApplyBroker {
  private probes = new Map<string, Probe>()
  private goes = new Map<string, Go>()

  constructor(
    private readonly opts: {
      push: (e: NormalizedEvent) => void
      windows: () => number
      status: () => UpdateStatus
      answerMs?: number
      outcomeMs?: number
      goneGraceMs?: number
    },
  ) {}

  async apply(consent: () => Promise<string | null>, unasked?: () => string | null | undefined): Promise<ApplyOutcome> {
    const first = await this.probe()
    if (!first.ready) return { ok: false, error: first.error }
    const refused = await consent()
    if (refused) return { ok: false, error: refused }
    const ready = await this.probe()
    if (!ready.ready) return { ok: false, error: ready.error }
    const late = unasked?.()
    if (typeof late === 'string') return { ok: false, error: late }
    return this.go(ready, late === null)
  }

  probe(): Promise<ApplyProbe> {
    if (this.opts.windows() === 0) return Promise.resolve({ ready: false, error: NO_WINDOW })
    const requestId = randomUUID()
    return new Promise<ApplyProbe>((resolve) => {
      const p: Probe = {
        requestId,
        answered: new Set(),
        reasons: [],
        finish: (r) => {
          if (!this.probes.delete(requestId)) return
          clearTimeout(timer)
          resolve(r)
        },
      }
      const timer = setTimeout(() => p.finish(this.notReady(p)), this.opts.answerMs ?? ANSWER_MS)
      this.probes.set(requestId, p)
      this.opts.push({ type: 'update_apply_request', requestId })
    })
  }

  answer(client: number, answered: RpcParams<'updates.answerApply'>): { ticket: string | null } {
    const p = this.probes.get(answered.requestId)
    if (!p || p.answered.has(client)) return { ticket: null }
    p.answered.add(client)
    const { relaunch, windowVersion } = answered
    const a = relaunch !== undefined && windowVersion ? { requestId: answered.requestId, ...applyVerdict(this.opts.status(), windowVersion, relaunch) } : answered
    if (a.ready) {
      const ticket = randomUUID()
      p.finish({ ready: true, requestId: a.requestId, ticket, client, ...(a.version ? { version: a.version } : {}) })
      return { ticket }
    }
    const reason = a.reason?.trim() || 'That window cannot relaunch into the installed build.'
    if (!p.reasons.includes(reason)) p.reasons.push(reason)
    if (p.answered.size >= this.opts.windows()) p.finish(this.notReady(p))
    return { ticket: null }
  }

  go(ready: Extract<ApplyProbe, { ready: true }>, unasked = false): Promise<ApplyOutcome> {
    return new Promise<ApplyOutcome>((resolve) => {
      const g: Go = {
        requestId: ready.requestId,
        ticket: ready.ticket,
        client: ready.client,
        started: false,
        ...(ready.version ? { version: ready.version } : {}),
        finish: (o) => {
          if (!this.goes.delete(ready.ticket)) return
          clearTimeout(timer)
          clearTimeout(g.grace)
          resolve(o)
        },
      }
      const timer = setTimeout(
        () =>
          g.finish({
            ok: false,
            error: g.started
              ? 'The window said it was relaunching but is still open. Look at Centralu to see whether it relaunched.'
              : 'The window was told to relaunch but did not say whether it did. Look at Centralu to see whether it relaunched.',
          }),
        this.opts.outcomeMs ?? OUTCOME_MS,
      )
      this.goes.set(ready.ticket, g)
      this.opts.push({ type: 'update_apply_go', requestId: ready.requestId, ticket: ready.ticket, ...(unasked ? { unasked } : {}) })
    })
  }

  report(client: number, r: { requestId: string; ticket: string; started?: boolean; error?: string }): void {
    const g = this.goes.get(r.ticket)
    if (!g || g.requestId !== r.requestId) return
    g.client = client
    clearTimeout(g.grace)
    g.grace = undefined
    if (r.error) return g.finish({ ok: false, error: r.error })
    if (r.started) {
      g.started = true
      return
    }
    g.finish(this.relaunched(g))
  }

  clientGone(client: number): void {
    for (const g of [...this.goes.values()]) {
      if (g.client !== client) continue
      if (g.started) {
        g.finish(this.relaunched(g))
        continue
      }
      clearTimeout(g.grace)
      g.grace = setTimeout(() => g.finish({ ok: false, error: WINDOW_GONE }), this.opts.goneGraceMs ?? GONE_GRACE_MS)
    }
    for (const p of [...this.probes.values()]) {
      if (p.answered.size >= this.opts.windows()) p.finish(this.notReady(p))
    }
  }

  private relaunched(g: Go): ApplyOutcome {
    return { ok: true, ...(g.version ? { version: g.version } : {}) }
  }

  private notReady(p: Probe): ApplyProbe {
    if (p.reasons.length === 0) return { ready: false, error: this.opts.windows() === 0 ? NO_WINDOW : NO_ANSWER }
    return { ready: false, error: `Nothing was relaunched. ${p.reasons.join(' ')}` }
  }
}
