import { nudgeShares, type AutoCompact, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import { COMPACT_FLOOR_TOKENS, COMPACT_LABELS } from './self-compaction.js'

/** The call every notice here names: compacting with the next step set */

/**
 * Telling a session its context is growing (#1492, docs/agent-host/context-compaction.md). An agent cannot see how full its
 * context is (`sessions` compact, #1478, only works when the agent thinks of it), so when the context passes a first share (45% of
 * the model's window by default) Centralu tells it, once, its size and to call `sessions` compact with `then` set to what it does
 * next when this step is done (#2024), and once more at a second share below the share the tool compacts at by itself
 * (`nudgeShares`: 10 points below it by default, never at or above it), where that compaction would come in the middle of work.
 * The note rides in with the session's next input or tool result (`SessionHandle.nudge`) and never starts or interrupts a turn
 * (a session at rest is `SelfCompaction`'s). During a turn the size is the input of the session's own last model request
 * (`usage_update.request`), as the tool's reading (`context_update`) comes at a turn's end for Claude, too late. **Once per
 * share per compaction cycle:** a compaction of any kind or a fresh conversation starts the cycle again; a host counts the
 * shares a session's stored reading was past when it first heard of it as told (#1913), so a woken session is not told again.
 */

/** How full a session's context is, for its note (W25): the second note also says where the tool compacts by itself (`point`) */
export type ContextFilling = { second: boolean; percent: number; used: string; point: number | null }

/** What a `sessions` compact request comes to, for its answer (`SelfCompaction.request`) */
export type CompactAsked = {
  then: boolean
  /** The focus line goes to a tool whose compact takes none */
  aside: boolean
  /** An earlier request was there, and what of it this one replaced; null when there was none */
  replaced: { focus: boolean; then: boolean } | null
}

/** A request that joins a compaction already on its way: whether it came with a focus line, and what became of the `then`s */
export type CompactJoined = { focus: boolean; then: 'new' | 'replaces' | 'dropped' | 'none' }

/** The words of the compaction module's facts, which the MCP module writes (design §10: `COMPACT_TEXTS`, tools/compact-texts.ts) */
export type CompactTexts = {
  /** W25: the note the session is given */
  contextFilling(fact: ContextFilling): string
  /** The person's line that the note was taken */
  toldLine(percent: number): string
  notKnown: string
  noCommand: string
  thenTooLong(length: number, max: number): string
  /** Refused a moment ago at this size, for `why` */
  refusedAgain(why: string): string
  joined(j: CompactJoined): string
  asked(a: CompactAsked): string
  /** The turn that carries the step set with `then`: after the compaction, or after a request that did not compact for `why` */
  stepTurn(s: { why: string | null; ahead: boolean; focusAside: string | null; then: string }): string
  /** The step was not sent, for `why`; `done`: the compaction happened */
  stepNotSent(then: string, why: string, done: boolean): string
  /** The step could not be given to the session; `why` null: the compaction happened */
  stepNotTaken(then: string, why: string | null): string
  /** A host that took over could not tell how far the request had come (`how`) */
  hostChanged(then: string, how: string): string
}

export type ContextNudgesHost = {
  readonly texts: CompactTexts
  session(sessionId: string): SessionInfo | undefined
  /** The model's own context window when Centralu has read it, else null (`ModelWindows.of`, #1553): the record for this tool and model, which a floor is never written to */
  window(session: SessionInfo): number | null
  setting(): AutoCompact
  /** Whether the session can call `sessions` compact */
  hasCompactTool(sessionId: string): boolean
  /** `SessionHandle.nudge`: whether the tool took the note (a promise when it knows later). False for a session with no process */
  nudge(sessionId: string, text: string): boolean | Promise<boolean>
  /** A line in the conversation, in Centralu's name, under the head `label` */
  notice(sessionId: string, text: string, label: string): void
}

/** What a session was last told, and what is waiting to be told */
type Cycle = { told: Set<'first' | 'second'>; waiting: 'first' | 'second' | null; size: number; sending: boolean; point: number | null }

const freshCycle = (): Cycle => ({ told: new Set(), waiting: null, size: 0, sending: false, point: null })

export class ContextNudges {
  private readonly cycles = new Map<string, Cycle>()
  /**
   * Each session's stored reading (`context.used`, its size at its last request the host before stored) as it was when this host first heard of
   * it, while the notices were on then (#1913): what that host left. Null: nothing to seed
   */
  private readonly firstReading = new Map<string, number | null>()
  private stopped = false

  constructor(private readonly host: ContextNudgesHost) {}

  /** Hears every event of every session. Never throws into the caller's event */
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
        // A failed compaction shrank nothing: the cycle goes on. A new one starts from nothing: the reading kept from before it is not its size
        if (!e.failed) this.cycles.set(id, freshCycle())
        return
      case 'usage_update':
        // A subagent has a prompt of its own: its requests say nothing of this conversation's size
        if (e.request && e.request.agent === undefined) this.requested(id, e.request.inputTokens + e.request.cacheReadTokens + (e.request.cacheCreationTokens ?? 0))
        return
      default:
    }
  }

  /** A session this host has not heard of before: its stored reading, kept while the notices are on (with them off, the host before told nothing) */
  private firstSight(id: string): void {
    const m = this.host.session(id)
    if (!m) return
    const { controlled, nudge } = this.host.setting()
    this.firstReading.set(id, controlled && nudge ? m.context?.used ?? null : null)
  }

  /**
   * The session's cycle. The first this host makes for a session (#1913) counts the shares its stored reading was past when this host first
   * heard of it (`firstReading`) as told: the host before told them, and a woken session must not be told again in its wake. A reading taken in
   * this host seeds nothing (its requests were seen here), and a cycle a compaction or a reset started here is never seeded. The second share
   * is judged against the setting's share when the process has said no point yet (a woken process says it only with its first reading)
   */
  private cycle(id: string, m: SessionInfo, window: number, setting: AutoCompact): Cycle {
    let c = this.cycles.get(id)
    if (c) return c
    this.cycles.set(id, (c = freshCycle()))
    const stored = this.firstReading.get(id)
    if (stored) for (const k of this.crossed(c, stored / window, m, window, setting, setting.share).keys) c.told.add(k)
    return c
  }

  /**
   * The shares not yet told that `share` is past, and the point the tool compacts at as a share (null while it has said none). `assumed`: the
   * point to judge the second share against while none is known (seeding only)
   */
  private crossed(c: Cycle, share: number, m: SessionInfo, window: number, setting: AutoCompact, assumed: number | null = null): { keys: ('first' | 'second')[]; point: number | null } {
    // Where the session's running process compacts, as the tool said it (`context.compactAt`), not what the setting says now: the setting reaches a process at its next start
    const point = m.context?.compactAt !== undefined && m.context.compactAt < window ? m.context.compactAt / window : null
    const { first, second } = nudgeShares({ ...setting, share: point ?? setting.share })
    // A share at or above the tool's own is never told: the tool compacts before the session gets there (the process's point, else the setting's share while it has said none). The second share is below that point, so without a known point it is not told at all
    const shares = [
      ['first', first],
      ['second', second],
    ] as const
    const below = point ?? assumed
    const keys = shares.filter(([k, at]) => !c.told.has(k) && (k === 'first' ? at < (point ?? setting.share) : below !== null && at < below) && at <= share).map(([k]) => k)
    return { keys, point }
  }

  /**
   * Only where the nudge can be acted on: a session that has `sessions` compact (an ordinary session and the Assistant), with
   * Centralu's control on (`autoCompact.controlled`) and the notices on, over the compaction floor (a smaller context would be
   * refused) and under the tool's own share (a share at or above it is never told). A request that crosses both shares at once
   * says it once. A note the tool does not take now (Codex between turns, or in a compact turn) waits and goes with a later
   * request of a running turn
   */
  private requested(id: string, size: number): void {
    // Cheapest first: this runs for every model request of every session
    if (size < COMPACT_FLOOR_TOKENS) return
    const setting = this.host.setting()
    const m = this.host.session(id)
    if (!m || !setting.controlled || !setting.nudge || !this.host.hasCompactTool(id)) return
    // The model's full window, as the gauge shows the share (#1553); with only a floor under it known, a share of it would be told wrong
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
    // A note is on its way and the tool has not said yet whether it took it: one at a time
    if (!which || c.sending) return
    const percent = Math.round((c.size / window) * 100)
    const used = `${Math.round(c.size / 1000)}k of ${Math.round(window / 1000)}k tokens`
    const text = this.host.texts.contextFilling({ second: which === 'second', percent, used, point: c.point })
    const failed = (err: unknown) => {
      // Not told: the share stays told, so a failing send is not repeated with every request
      c.waiting = null
      console.error(`[compact] ${id.slice(0, 8)}: could not send the context notice: ${err instanceof Error ? err.message : String(err)}`)
    }
    const answered = (took: boolean) => {
      // Not taken (a turn that has ended, or none that can be steered): it waits for a later request of a running turn
      if (!took) return
      c.waiting = null
      this.host.notice(id, this.host.texts.toldLine(percent), COMPACT_LABELS.contextFilling)
    }
    let took: boolean | Promise<boolean>
    try {
      took = this.host.nudge(id, text)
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
        // A compaction while it was on its way started a new cycle: this note belongs to the one before
        if (!this.stopped && this.cycles.get(id) === c) answered(ok)
      },
      (err: unknown) => {
        c.sending = false
        if (!this.stopped && this.cycles.get(id) === c) failed(err)
      },
    )
  }

  /** The host is leaving: nothing is told after this, and nothing waits to be */
  stop(): void {
    this.stopped = true
    this.cycles.clear()
    this.firstReading.clear()
  }
}
