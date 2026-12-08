import type { SessionCore } from './session-core.js'
import { SHUTDOWN_WORDS, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import type { SessionRecord } from './session-record.js'
import { RECONNECTING_FLAG_MS, interruptionAfter } from './interruptions.js'

/**
 * What the interruption watch reaches of the sessions (#428), typed as the sessions wire declares each member. The
 * sessions wire builds it with getters for its fields (`SessionsModule.parts`), so each is read when used, never kept.
 */
export type InterruptionWatchHost = Pick<SessionCore, 'emit' | 'meta' | 'writeSession'> & { readonly record: SessionRecord } & {
  /** `HostTenure.disposing`, typed here: host-tenure.ts imports back into this file */
  readonly disposing: boolean
}

/**
 * The conversation's record of a turn lost with its process (#698): Centralu quit, or the system ended under the host (#1397).
 * Only what happened: the note above the composer offers Continue (#2360)
 */
const lostTurnLine = (reason: 'quit' | 'shutdown'): string => {
  const cause = reason === 'quit' ? 'Centralu quit or restarted' : SHUTDOWN_WORDS.charAt(0).toUpperCase() + SHUTDOWN_WORDS.slice(1)
  return `${cause} while this turn was running, so it stopped before it finished.`
}

/**
 * A session's `interruption` (#698), kept with its events: the turn's ending as `interruptionAfter` reads it, the
 * `reconnecting` flag of a tool retrying past `RECONNECTING_FLAG_MS`, and the stop of a turn a quit cut. The rules are
 * interruptions.ts; this holds the clocks and writes the session. Moved out of the session manager as it was (#428);
 * what it reaches of the manager is `InterruptionWatchHost`.
 */
export class InterruptionWatch {
  constructor(private readonly host: InterruptionWatchHost) {}

  /** Sessions whose tool is `retrying`, and since when (#698): flagged `reconnecting` once it lasts `RECONNECTING_FLAG_MS` */
  readonly reconnecting = new Map<string, { since: number; timer: ReturnType<typeof setTimeout> }>()

  /**
   * Keeps `interruption` with the event (#698): `interruptionAfter` for the turn's ending, and the `reconnecting` flag
   * for a tool that has been `retrying` past `RECONNECTING_FLAG_MS`. Only `retrying` starts the clock: a quiet session
   * is not a stuck one.
   */
  trackInterruption(e: NormalizedEvent, m: Readonly<SessionInfo>, endedTurn: boolean): void {
    const next = interruptionAfter(e, Date.now(), endedTurn, m)
    // The reconnecting flag stands while the tool still retries, whatever else the turn says meanwhile
    const stillReconnecting = m.interruption?.reason === 'reconnecting' && m.state === 'working' && m.activity === 'retrying'
    if (next !== undefined && !stillReconnecting) this.host.writeSession(m, { interruption: next })
    const retrying = m.state === 'working' && m.activity === 'retrying'
    if (retrying) {
      if (!this.reconnecting.has(m.id)) this.watchReconnecting(m.id)
      return
    }
    this.stopWatchingReconnect(m.id)
    if (m.interruption?.reason === 'reconnecting') this.host.writeSession(m, { interruption: null })
  }

  /** Ends a reconnect episode's clock: the tool stopped retrying, the turn ended, or the session is gone */
  stopWatchingReconnect(sessionId: string): void {
    const watch = this.reconnecting.get(sessionId)
    if (watch) clearTimeout(watch.timer)
    this.reconnecting.delete(sessionId)
  }

  private watchReconnecting(sessionId: string): void {
    // A quitting host starts no clock: the next host starts its own from the session's next event (#698)
    if (this.host.disposing) return
    const since = Date.now()
    // The entry stays after it fires, so a later event of the same episode does not start the clock again
    const timer = setTimeout(() => {
      const m = this.host.meta.get(sessionId)
      if (!m || m.state !== 'working' || m.activity !== 'retrying') return
      console.error(`[sessions] ${sessionId.slice(0, 8)} has been reconnecting to its API for ${Math.round(RECONNECTING_FLAG_MS / 60_000)} min`)
      const interruption = { reason: 'reconnecting' as const, at: since }
      this.host.writeSession(m, { interruption })
      this.host.emit({ type: 'interruption', sessionId, interruption })
    }, RECONNECTING_FLAG_MS)
    timer.unref?.()
    this.reconnecting.set(sessionId, { since, timer })
  }

  /**
   * The turn went with its process (#698): a start found the session mid-turn with no process left (a full quit, a
   * reboot, a crash the keeper did not survive), or a kept process could not be re-attached. `shutdown`: the start found the
   * last host recorded the system ending (a shutdown, restart or sign-out, #1397), which is said so rather than as a quit. The session is reset to
   * `idle` with a line that says so, and the interruption puts the session in the inbox with a way to continue: without
   * them the conversation would simply stop with no mark.
   */
  markTurnLost(m: Readonly<SessionInfo>, announce: boolean, reason: 'quit' | 'shutdown' = 'quit'): void {
    const interruption = { reason, at: Date.now() }
    this.host.writeSession(m, { interruption })
    const notice: NormalizedEvent = {
      type: 'notice',
      sessionId: m.id,
      level: 'warning',
      from: 'Centralu',
      label: 'stopped',
      text: lostTurnLine(reason),
    }
    const seq = this.host.record.persistMessage(notice, m)
    if (!announce) return
    this.host.emit(seq != null ? ({ ...notice, seq } as NormalizedEvent) : notice)
    this.host.emit({ type: 'interruption', sessionId: m.id, interruption })
  }

  /** Every reconnect clock ends: the host is leaving (#698) */
  stopAll(): void {
    for (const id of [...this.reconnecting.keys()]) this.stopWatchingReconnect(id)
  }
}
