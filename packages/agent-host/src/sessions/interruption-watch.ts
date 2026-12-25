import type { HostTenure } from './port.js'
import type { SessionCore } from './session-core.js'
import { SHUTDOWN_WORDS, unseenLoss, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import type { SessionRecord } from './session-record.js'
import { RECONNECTING_FLAG_MS, interruptionAfter, overLoss } from './interruptions.js'

export type InterruptionWatchHost = Pick<SessionCore, 'emit' | 'meta' | 'writeSession'>

export type InterruptionWatchOwn = {
  readonly record: Pick<SessionRecord, 'persistMessage'>
  readonly tenure: Pick<HostTenure, 'disposing'>
}

const lostTurnLine = (reason: 'quit' | 'shutdown'): string => {
  const cause = reason === 'quit' ? 'Centralu quit or restarted' : SHUTDOWN_WORDS.charAt(0).toUpperCase() + SHUTDOWN_WORDS.slice(1)
  return `${cause} while this turn was running, so it stopped before it finished.`
}

export class InterruptionWatch {
  constructor(
    private readonly host: InterruptionWatchHost,
    private readonly own: () => InterruptionWatchOwn,
  ) {}

  readonly reconnecting = new Map<string, { since: number; timer: ReturnType<typeof setTimeout> }>()

  trackInterruption(e: NormalizedEvent, m: Readonly<SessionInfo>, endedTurn: boolean): void {
    const next = overLoss(m.interruption, interruptionAfter(e, Date.now(), endedTurn, m))
    const stillReconnecting = m.interruption?.reason === 'reconnecting' && m.state === 'working' && m.activity === 'retrying'
    if (next !== undefined && (!stillReconnecting || next?.undelivered)) this.host.writeSession(m, { interruption: next })
    const retrying = m.state === 'working' && m.activity === 'retrying'
    if (retrying) {
      if (!this.reconnecting.has(m.id)) this.watchReconnecting(m.id)
      return
    }
    this.stopWatchingReconnect(m.id)
    if (m.interruption?.reason === 'reconnecting') this.host.writeSession(m, { interruption: null })
  }

  stopWatchingReconnect(sessionId: string): void {
    const watch = this.reconnecting.get(sessionId)
    if (watch) clearTimeout(watch.timer)
    this.reconnecting.delete(sessionId)
  }

  private watchReconnecting(sessionId: string): void {
    if (this.own().tenure.disposing) return
    const since = Date.now()
    const timer = setTimeout(() => {
      const m = this.host.meta.get(sessionId)
      if (!m || m.state !== 'working' || m.activity !== 'retrying' || unseenLoss(m.interruption)) return
      console.error(`[sessions] ${sessionId.slice(0, 8)} has been reconnecting to its API for ${Math.round(RECONNECTING_FLAG_MS / 60_000)} min`)
      const interruption = { reason: 'reconnecting' as const, at: since }
      this.host.writeSession(m, { interruption })
      this.host.emit({ type: 'interruption', sessionId, interruption })
    }, RECONNECTING_FLAG_MS)
    timer.unref?.()
    this.reconnecting.set(sessionId, { since, timer })
  }

  markTurnLost(m: Readonly<SessionInfo>, announce: boolean, reason: 'quit' | 'shutdown' = 'quit'): void {
    const interruption = overLoss(m.interruption, { reason, at: Date.now() })
    this.host.writeSession(m, { interruption })
    const notice: NormalizedEvent = {
      type: 'notice',
      sessionId: m.id,
      level: 'warning',
      from: 'Centralu',
      label: 'stopped',
      text: lostTurnLine(reason),
    }
    const seq = this.own().record.persistMessage(notice, m)
    if (!announce) return
    this.host.emit(seq != null ? ({ ...notice, seq } as NormalizedEvent) : notice)
    this.host.emit({ type: 'interruption', sessionId: m.id, interruption })
  }

  stopAll(): void {
    for (const id of [...this.reconnecting.keys()]) this.stopWatchingReconnect(id)
  }
}
