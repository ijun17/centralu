import { nudgeShares, type AutoCompact, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import { COMPACT_LABELS, type CompactTexts } from './self-compaction.js'


export type ContextNudgesHost = {
  readonly texts: CompactTexts
  session(sessionId: string): SessionInfo | undefined
  window(session: SessionInfo): number | null
  setting(): AutoCompact
  hasCompactTool(sessionId: string): boolean
  floor(sessionId: string): number
  nudge(sessionId: string, text: string, percent: number, stands: () => boolean): boolean | Promise<boolean>
  notice(sessionId: string, text: string, label: string): void
}

type Cycle = { told: Set<'first' | 'second'>; waiting: 'first' | 'second' | null; size: number; sending: boolean; point: number | null }

const freshCycle = (): Cycle => ({ told: new Set(), waiting: null, size: 0, sending: false, point: null })

export class ContextNudges {
  private readonly cycles = new Map<string, Cycle>()
  private readonly firstReading = new Map<string, number | null>()
  private stopped = false

  constructor(private readonly host: ContextNudgesHost) {}

  observe(e: NormalizedEvent): void {
    const id = e.sessionId
    if (!id || this.stopped) return
    if (e.type !== 'session_deleted' && !this.firstReading.has(id)) this.firstSight(id)
    switch (e.type) {
      case 'session_deleted':
        this.cycles.delete(id)
        this.firstReading.delete(id)
        return
      case 'conversation_reset':
        this.cycles.set(id, freshCycle())
        return
      case 'compaction':
        if (!e.failed) this.cycles.set(id, freshCycle())
        return
      case 'usage_update':
        if (e.request && e.request.agent === undefined) this.requested(id, e.request.inputTokens + e.request.cacheReadTokens + (e.request.cacheCreationTokens ?? 0))
        return
      default:
    }
  }

  private firstSight(id: string): void {
    const m = this.host.session(id)
    if (!m) return
    const { controlled, nudge } = this.host.setting()
    this.firstReading.set(id, controlled && nudge ? m.context?.used ?? null : null)
  }

  private cycle(id: string, m: SessionInfo, window: number, setting: AutoCompact): Cycle {
    let c = this.cycles.get(id)
    if (c) return c
    this.cycles.set(id, (c = freshCycle()))
    const stored = this.firstReading.get(id)
    if (stored) for (const k of this.crossed(c, stored / window, m, window, setting, setting.share).keys) c.told.add(k)
    return c
  }

  private crossed(c: Cycle, share: number, m: SessionInfo, window: number, setting: AutoCompact, assumed: number | null = null): { keys: ('first' | 'second')[]; point: number | null } {
    const point = m.context?.compactAt !== undefined && m.context.compactAt < window ? m.context.compactAt / window : null
    const { first, second } = nudgeShares({ ...setting, share: point ?? setting.share })
    const shares = [
      ['first', first],
      ['second', second],
    ] as const
    const below = point ?? assumed
    const keys = shares.filter(([k, at]) => !c.told.has(k) && (k === 'first' ? at < (point ?? setting.share) : below !== null && at < below) && at <= share).map(([k]) => k)
    return { keys, point }
  }

  private requested(id: string, size: number): void {
    if (size < this.host.floor(id)) return
    const setting = this.host.setting()
    const m = this.host.session(id)
    if (!m || !setting.controlled || !setting.nudge || !this.host.hasCompactTool(id)) return
    const window = this.host.window(m)
    if (window === null || window <= 0) return
    const c = this.cycle(id, m, window, setting)
    c.size = size
    const { keys: crossed, point } = this.crossed(c, size / window, m, window, setting)
    c.point = point
    if (crossed.length > 0) {
      for (const k of crossed) c.told.add(k)
      c.waiting = crossed.includes('second') ? 'second' : 'first'
    }
    if (c.waiting) this.deliver(id, c, m, window)
  }

  private deliver(id: string, c: Cycle, m: SessionInfo, window: number): void {
    const which = c.waiting
    if (!which || c.sending) return
    const percent = Math.round((c.size / window) * 100)
    const used = `${Math.round(c.size / 1000)}k of ${Math.round(window / 1000)}k tokens`
    const text = this.host.texts.contextFilling({ second: which === 'second', percent, used, point: c.point })
    const settled = () => {
      if (c.waiting === which) c.waiting = null
    }
    const failed = (err: unknown) => {
      settled()
      console.error(`[compact] ${id.slice(0, 8)}: could not send the context notice: ${err instanceof Error ? err.message : String(err)}`)
    }
    const answered = (took: boolean) => {
      if (!took) return
      settled()
      this.host.notice(id, this.host.texts.toldLine(percent), COMPACT_LABELS.contextFilling)
    }
    const stands = () => !this.stopped && this.cycles.get(id) === c
    let took: boolean | Promise<boolean>
    try {
      took = this.host.nudge(id, text, percent, stands)
    } catch (err) {
      failed(err)
      return
    }
    if (typeof took === 'boolean') {
      answered(took)
      return
    }
    c.sending = true
    void took.then(
      (ok) => {
        c.sending = false
        if (stands()) answered(ok)
      },
      (err: unknown) => {
        c.sending = false
        if (stands()) failed(err)
      },
    )
  }

  stop(): void {
    this.stopped = true
    this.cycles.clear()
    this.firstReading.clear()
  }
}
