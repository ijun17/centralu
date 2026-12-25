import { durationText } from '../../timing.js'
import { COMPACT_GROWTH_TOKENS, CONTEXT_FILLING_LABEL, type AutoCompact, type NormalizedEvent, type SessionInfo, type ToolName } from '@cc/protocol'
import { inTurn, type SessionIdle } from '../../idle.js'
import type { StoredThen, ThenKeep, ThenStage } from './then-keep.js'
import { withHookText } from '../hooks.js'
import { HOUR_MS } from '../../kernel/time-constants.js'

export type ContextFilling = { second: boolean; percent: number; used: string; point: number | null }

export type CompactAsked = {
  then: boolean
  aside: boolean
  replaced: { focus: boolean; then: boolean } | null
  floor: number
}

export type CompactRefusal = { used: number | null; floor: number }

export type CompactJoined = { focus: boolean; then: 'new' | 'replaces' | 'dropped' | 'none' }

export type CompactOutcome =
  | { state: 'not_known' }
  | { state: 'no_command' }
  | { state: 'then_too_long'; length: number; max: number }
  | { state: 'under_floor'; used: number; floor: number }
  | ({ state: 'refused_again' } & CompactRefusal & { used: null })
  | ({ state: 'joined' } & CompactJoined)
  | ({ state: 'asked' } & CompactAsked)

export type CompactTexts = {
  contextFilling(fact: ContextFilling): string
  notCompacted(r: CompactRefusal): string
  toldLine(percent: number): string
  compacted: string
  stepTurn(s: { why: string | null; ahead: boolean; focusAside: string | null; then: string }): string
  stepNotSent(then: string, why: string, done: boolean): string
  stepNotTaken(then: string, why: string | null): string
  hostChanged(then: string, how: string): string
}

export const COMPACT_LABELS = {
  stepAfter: 'next step after compaction',
  refused: 'nothing compacted',
  refusedStepLost: 'nothing compacted, next step not sent',
  stepNotSent: 'next step not sent',
  wentOnAfterRestart: 'went on after a restart',
  restarted: 'restart during a compaction',
  contextFilling: CONTEXT_FILLING_LABEL,
} as const

export const COMPACT_FLOOR_TOKENS = 100_000
export const IDLE_COMPACT_MINUTES = 10
const SWEEP_MS = 60_000
const COMPACT_STALE_MS = 30 * 60_000
const READING_WAIT_MS = 5_000
const FOCUS_MAX_CHARS = 300
export const WARN_COMPACT_CYCLES_PER_HOUR = 6
const THEN_MAX_CHARS = 4_000
export const THEN_SETTLE_MS = 3_000
export const THEN_QUEUE_MAX_MS = 60_000
const THEN_LOOK_MS = 250
const THEN_LOOKS = 12
export const THEN_KEEP_MS = HOUR_MS

export type SelfCompactionHost = {
  readonly texts: CompactTexts
  sessions(): SessionInfo[]
  session(sessionId: string): SessionInfo | undefined
  idle(sessionId: string): SessionIdle
  window(session: SessionInfo): number | null
  running(sessionId: string): boolean
  ready(sessionId: string): boolean
  setting(): AutoCompact
  command(sessionId: string, tool: ToolName, focus: string | null): string | null
  send(sessionId: string, text: string): void
  queued(sessionId: string): boolean | null
  dropped(sessionId: string): void
  sendThen(sessionId: string, text: string, line: string, label: string, stands: () => boolean, compacted: boolean): Promise<void>
  keep: ThenKeep
  warnCycles(sessionId: string, count: number): void
  nudge(sessionId: string, text: string): boolean | Promise<boolean>
  addedAfter(sessionId: string): Promise<string> | null
  notice(sessionId: string, text: string, label: string): void
  now?: () => number
}

type Compacting = {
  sentAt: number
  started: boolean
  compacted: boolean
  ended: boolean
  then: string | null
  refused: string | null
  focusAside: string | null
  ahead: boolean
}

type Request = { focus: string | null; then: string | null; endedAt: number | null; held: boolean; size: number | null }

type Base = { size: number | null; requested: boolean; unread: boolean }

export class SelfCompaction {
  private readonly pending = new Map<string, Request>()
  private readonly compacting = new Map<string, Compacting>()
  private readonly restSince = new Map<string, number>()
  private readonly wasBusy = new Map<string, boolean>()
  private readonly read = new Set<string>()
  private readonly late = new Set<string>()
  private readonly waits = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly refusedUnread = new Set<string>()
  private readonly settling = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly lastRequest = new Map<string, number>()
  private readonly bases = new Map<string, Base>()
  private readonly owed = new Map<string, string[]>()
  private readonly stepping = new Map<string, { opened: boolean; forgotten: boolean; withdrawn: boolean }>()
  private readonly doneAsked = new Set<string>()
  private timer: ReturnType<typeof setInterval> | null = null
  private stopped = false

  constructor(private readonly host: SelfCompactionHost) {}

  private now(): number {
    return (this.host.now ?? Date.now)()
  }

  private takesFocus(id: string, tool: ToolName): boolean {
    return this.host.command(id, tool, 'focus') !== this.host.command(id, tool, null)
  }

  private get texts(): CompactTexts {
    return this.host.texts
  }

  floor(id: string): number {
    const size = this.bases.get(id)?.size ?? null
    return size === null ? COMPACT_FLOOR_TOKENS : size + COMPACT_GROWTH_TOKENS
  }

  request(sessionId: string, focus?: string, then?: string): CompactOutcome {
    const m = this.host.session(sessionId)
    if (!m) return { state: 'not_known' }
    if (this.host.command(sessionId, m.tool, null) === null) return { state: 'no_command' }
    const next = then?.trim() || null
    if (next && next.length > THEN_MAX_CHARS) {
      return { state: 'then_too_long', length: next.length, max: THEN_MAX_CHARS }
    }
    const line = focus?.replace(/\s+/g, ' ').trim().slice(0, FOCUS_MAX_CHARS) || null
    const flight = this.compacting.get(sessionId)
    if (flight && !flight.ended) {
      const earlier = flight.then !== null
      flight.then = next
      if (next) this.stage(sessionId, flight, flight.compacted ? 'compacted' : 'sent')
      else if (earlier) this.erase(sessionId)
      return { state: 'joined', focus: line !== null, then: next ? (earlier ? 'replaces' : 'new') : earlier ? 'dropped' : 'none' }
    }
    const size = this.lastRequest.get(sessionId) ?? this.reading(sessionId, m)
    const floor = this.floor(sessionId)
    if (size !== null && size < floor) return { state: 'under_floor', used: size, floor }
    if (next && size === null && this.refusedUnread.has(sessionId)) return { state: 'refused_again', used: null, floor }
    const heldThen = flight?.ended ? flight.then : null
    if (flight && heldThen) {
      flight.then = null
      this.stopSettling(sessionId)
      this.compacting.delete(sessionId)
    }
    const before = this.pending.get(sessionId)
    const earlierThen = before?.then ?? heldThen
    this.pending.set(sessionId, { focus: line, then: next, endedAt: null, held: false, size: null })
    if (next) this.save(sessionId, { stage: 'asked', then: next, focusAside: null, ahead: false, why: null, at: this.now() })
    else if (earlierThen) this.erase(sessionId)
    const aside = line !== null && !this.takesFocus(sessionId, m.tool)
    const replaced = before || heldThen ? { focus: line !== null, then: Boolean(next || earlierThen) } : null
    return { state: 'asked', then: next !== null, aside, replaced, floor }
  }

  compactTurn(sessionId: string): boolean {
    const c = this.compacting.get(sessionId)
    return !!c && c.started && c.compacted && !c.ended
  }

  compacts(sessionId: string): boolean {
    const c = this.compacting.get(sessionId)
    return !!c && !c.ended
  }

  requested(sessionId: string): boolean {
    return this.pending.has(sessionId)
  }

  goesOn(sessionId: string): boolean {
    return !!this.pending.get(sessionId)?.then || !!this.compacting.get(sessionId)?.then || this.stepping.get(sessionId)?.opened === false
  }

  stepOpens(sessionId: string): boolean {
    const step = this.stepping.get(sessionId)
    if (!step || step.opened) return false
    step.opened = true
    return true
  }

  private async goOn(id: string, text: string, line: string, label: string, compacted = false): Promise<'sent' | 'dropped' | 'withdrawn'> {
    const step = { opened: false, forgotten: false, withdrawn: false }
    this.stepping.set(id, step)
    try {
      await this.host.sendThen(id, text, line, label, () => !step.forgotten && !step.withdrawn, compacted)
      return 'sent'
    } catch (err) {
      if (step.forgotten) return 'dropped'
      this.stepping.delete(id)
      if (step.withdrawn) return 'withdrawn'
      throw err
    }
  }

  observe(e: NormalizedEvent, endedTurn: boolean): void {
    const id = e.sessionId
    if (!id || this.stopped) return
    if (e.type === 'context_update' && e.exactness === 'estimate') return
    if (e.type === 'session_deleted') return this.forget(id)
    const m = this.host.session(id)
    if (!m) return
    if (e.type === 'context_update') {
      const base = this.bases.get(id)
      if (base?.unread) this.bases.set(id, { ...base, size: base.size ?? e.used, unread: false })
      this.refusedUnread.delete(id)
    }
    const compacted = e.type === 'compaction' && !e.failed
    if (compacted) {
      this.bases.set(id, { size: null, requested: false, unread: true })
      this.doneAsked.delete(id)
    }
    if (e.type === 'conversation_reset') this.bases.delete(id)
    if (compacted || e.type === 'conversation_reset') {
      const waiting = this.pending.get(id)
      if (waiting) waiting.size = null
      this.read.delete(id)
      this.lastRequest.delete(id)
    }
    const busy = inTurn(m.state)
    const wasBusy = this.wasBusy.get(id) ?? false
    this.wasBusy.set(id, busy)
    if (busy || (e.type === 'session_live' && e.live)) this.restSince.delete(id)
    const turnStarted = busy && !wasBusy
    if (turnStarted) {
      this.read.delete(id)
      this.lastRequest.delete(id)
    }
    if (this.owed.size > 0 && (turnStarted || (e.type === 'usage_update' && e.request))) this.flushOwed(id)
    const owed = e.type === 'context_update' && this.late.delete(id)
    if (e.type === 'context_update' && !owed) this.read.add(id)
    if (e.type === 'usage_update' && e.request && e.request.agent === undefined) {
      const size = e.request.inputTokens + e.request.cacheReadTokens + (e.request.cacheCreationTokens ?? 0)
      const base = this.bases.get(id)
      if (size > 0) this.lastRequest.set(id, size)
      if (size > 0 && base && !base.requested) this.bases.set(id, { ...base, size, requested: true })
    }
    const sent = this.compacting.get(id)
    if (turnStarted && sent) {
      if (sent.ended || (sent.compacted && !sent.started)) {
        if (sent.then) {
          sent.ended = true
          sent.ahead = true
          this.stopSettling(id)
          this.stage(id, sent, sent.refused === null ? 'compacted' : 'refused')
        } else this.compacting.delete(id)
      } else sent.started = true
    }
    const req = this.pending.get(id)
    if (turnStarted && req) {
      if (req.held) this.drop(id, 'a card was open when the turn ended and the person’s answer started the next turn', true)
      else this.stopWaiting(id, req)
    }
    if (e.type === 'error' && sent && !sent.started && !sent.ended) this.refuseFlight(id, sent, 'the tool refused the compact')
    const mine = this.compacting.get(id)
    if (e.type === 'compaction' && mine && !mine.compacted && e.trigger !== 'auto') {
      mine.compacted = true
      if (e.failed && mine.then) {
        mine.refused = `the tool reported the compaction failed${e.reason ? `: ${e.reason}` : ''}`
        this.refusal(id, mine.refused)
      }
      this.stage(id, mine, mine.refused === null ? 'compacted' : 'refused')
    }
    if (compacted && !mine?.then) this.askAfter(id)
    const live = this.pending.get(id)
    if (e.type === 'context_update' && live && live.endedAt !== null) return this.decide(id, e.used, m.tool)
    if (live?.held && this.releaseHeld(id, m)) return
    if (!endedTurn) return
    this.markRest(id)
    if (this.read.has(id)) this.late.delete(id)
    else this.late.add(id)
    const stopped = m.state === 'error' || e.type === 'limit_reached' || (e.type === 'state_change' && e.reason === 'interrupted')
    const onItsWay = this.stepping.get(id)
    if (stopped && onItsWay) onItsWay.withdrawn = true
    const c = this.compacting.get(id)
    if (c?.ended && c.then) {
      if (stopped) this.lose(id, c, 'the turn that ran first was interrupted')
      else this.settleThen(id, c)
    }
    if (c && c.started && !c.ended) {
      if (c.compacted) {
        c.ended = true
        if (stopped) this.lose(id, c, 'the compact turn was interrupted, or it ended in an error')
        else this.settleThen(id, c)
        return
      }
      if (stopped) {
        this.lose(id, c, 'the turn was interrupted before the compaction')
        this.compacting.delete(id)
      } else {
        c.ahead = true
        this.stage(id, c, 'sent')
      }
    }
    if (!live) return
    if (stopped) {
      this.drop(id, 'the person interrupted the turn, or it ended in an error', true)
      return
    }
    const grew = this.lastRequest.get(id) ?? (this.read.has(id) && m.context ? m.context.used : null)
    if (this.cardOpen(id)) {
      live.held = true
      live.size = grew
      return
    }
    if (grew !== null) this.decide(id, grew, m.tool)
    else this.awaitReading(id, live)
  }

  private releaseHeld(id: string, m: SessionInfo): boolean {
    const req = this.pending.get(id)
    if (!req?.held) return false
    if (!this.host.running(id)) {
      this.drop(id, 'the session had no process left', true)
      return true
    }
    if (inTurn(m.state) || this.cardOpen(id)) return false
    this.decide(id, req.size ?? this.reading(id, m), m.tool)
    return true
  }

  private reading(id: string, m: SessionInfo): number | null {
    return this.bases.get(id)?.unread ? null : (m.context?.used ?? 0)
  }

  private awaitReading(id: string, req: Request): void {
    req.endedAt = this.now()
    this.clearWait(id)
    const timer = setTimeout(() => {
      this.waits.delete(id)
      try {
        const live = this.pending.get(id)
        const m = this.host.session(id)
        if (live && live.endedAt !== null && m) this.decide(id, this.reading(id, m), m.tool)
        else if (live && !m) this.settle(id)
      } catch (err) {
        console.error(`[compact] ${id.slice(0, 8)}: could not decide the request: ${err instanceof Error ? err.message : String(err)}`)
      }
    }, READING_WAIT_MS)
    timer.unref?.()
    this.waits.set(id, timer)
  }

  private stopWaiting(id: string, req: Request): void {
    req.endedAt = null
    this.clearWait(id)
  }

  private clearWait(id: string): void {
    const t = this.waits.get(id)
    if (t) clearTimeout(t)
    this.waits.delete(id)
  }

  private settle(id: string): void {
    this.pending.delete(id)
    this.clearWait(id)
  }

  private save(id: string, record: StoredThen): void {
    try {
      this.host.keep.write(id, record)
    } catch (err) {
      console.error(`[compact] ${id.slice(0, 8)}: could not keep the next step for a host swap: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private erase(id: string): void {
    try {
      this.host.keep.clear(id)
    } catch {}
  }

  private eraseOwn(id: string, then: string): void {
    try {
      if (this.host.keep.read(id)?.then === then) this.host.keep.clear(id)
    } catch {}
  }

  private stage(id: string, c: Compacting, stage: ThenStage): void {
    if (c.then) this.save(id, { stage, then: c.then, focusAside: c.focusAside, ahead: c.ahead, why: c.refused, at: this.now() })
  }

  private drop(id: string, why: string, quiet = false): void {
    const req = this.pending.get(id)
    this.settle(id)
    if (!req?.then) return this.host.dropped(id)
    if (quiet) this.tell(id, req.then, why)
    else this.refuseRequest(id, req.then, why)
  }

  private decide(id: string, used: number | null, tool: ToolName): void {
    const req = this.pending.get(id)
    if (!req) return
    if (used === null || used < this.floor(id)) return this.refused(id, used)
    this.settle(id)
    this.fire(id, req.focus, tool, req.then)
  }

  private refused(id: string, used: number | null): void {
    if (used === null) this.refusedUnread.add(id)
    this.drop(id, this.texts.notCompacted({ used, floor: this.floor(id) }))
  }

  private lose(id: string, c: Compacting, why: string): void {
    const then = c.then
    c.then = null
    this.stopSettling(id)
    if (then) this.tell(id, then, why, c.compacted && c.refused === null)
  }

  private refusal(id: string, why: string): void {
    this.host.notice(id, `The compaction did not happen (${why}): the next step the agent set goes on without it`, COMPACT_LABELS.refused)
  }

  private refuseRequest(id: string, then: string, why: string): void {
    this.refusal(id, why)
    const entry: Compacting = { sentAt: this.now(), started: true, compacted: true, ended: true, then, refused: why, focusAside: null, ahead: false }
    this.compacting.set(id, entry)
    this.stage(id, entry, 'refused')
    this.settleThen(id, entry)
  }

  private refuseFlight(id: string, c: Compacting, why: string): void {
    if (!c.then) {
      this.compacting.delete(id)
      return
    }
    this.refusal(id, why)
    c.refused = why
    c.started = true
    c.compacted = true
    c.ended = true
    this.stage(id, c, 'refused')
    this.settleThen(id, c)
  }

  private settleThen(id: string, c: Compacting, looked = 0): void {
    this.stopSettling(id)
    if (!c.then) return
    const queued = this.queuedNow(id)
    const catching = queued === false && !this.host.ready(id)
    if (queued === false && !catching) return this.attempt(id, c)
    if (catching && looked >= THEN_LOOKS) return
    const timer = setTimeout(() => {
      this.settling.delete(id)
      try {
        if (catching) this.settleThen(id, c, looked + 1)
        else this.attempt(id, c)
      } catch (err) {
        console.error(`[compact] ${id.slice(0, 8)}: could not send the next step: ${err instanceof Error ? err.message : String(err)}`)
      }
    }, queued === true ? THEN_QUEUE_MAX_MS : queued === null ? THEN_SETTLE_MS : THEN_LOOK_MS)
    timer.unref?.()
    this.settling.set(id, timer)
  }

  private queuedNow(id: string): boolean | null {
    try {
      return this.host.queued(id)
    } catch {
      return null
    }
  }

  private stopSettling(id: string): void {
    const t = this.settling.get(id)
    if (t) clearTimeout(t)
    this.settling.delete(id)
  }

  private attempt(id: string, c: Compacting): void {
    const then = c.then
    if (!then || this.stopped || this.compacting.get(id) !== c || !this.host.ready(id)) return
    c.then = null
    void this.sendThen(id, { stage: c.refused === null ? 'compacted' : 'refused', then, focusAside: c.focusAside, ahead: c.ahead, why: c.refused, at: this.now() })
  }

  private async sendThen(id: string, rec: StoredThen): Promise<void> {
    let won = true
    try {
      won = this.host.keep.claim(id)
    } catch (err) {
      console.error(`[compact] ${id.slice(0, 8)}: could not claim the next step: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (!won) return
    try {
      const step = await this.goOn(id, this.texts.stepTurn(rec), rec.why === null ? 'Centralu sent the agent its next step after the compaction' : '', COMPACT_LABELS.stepAfter, rec.why === null && !this.doneAsked.has(id))
      if (step === 'dropped') return
      if (step === 'withdrawn') return this.tell(id, rec.then, 'the turn that ran first was interrupted', rec.why === null)
      this.eraseOwn(id, rec.then)
      this.counted(id)
    } catch (err) {
      if (this.stopped) return
      this.notTaken(id, rec)
      console.error(`[compact] ${id.slice(0, 8)}: could not send the next step: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private counted(id: string): void {
    try {
      const count = this.host.keep.cycle(id, this.now())
      if (count > WARN_COMPACT_CYCLES_PER_HOUR) this.host.warnCycles(id, count)
    } catch (err) {
      console.error(`[compact] ${id.slice(0, 8)}: could not count the cycle: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private tell(id: string, then: string, why: string, done = false): void {
    this.eraseOwn(id, then)
    if (done) {
      this.askAfter(id)
      this.host.notice(id, `The compaction is done, but the next step the agent set was not sent (${why})`, COMPACT_LABELS.stepNotSent)
      this.deliver(id, this.texts.stepNotSent(then, why, true))
      return
    }
    this.host.notice(id, `The compaction did not happen (${why}): the next step the agent set was not sent`, COMPACT_LABELS.refusedStepLost)
    this.deliver(id, this.texts.stepNotSent(then, why, false))
  }

  private notTaken(id: string, rec: StoredThen): void {
    this.eraseOwn(id, rec.then)
    this.host.notice(id, `${rec.why === null ? 'The compaction is done' : 'The compaction did not happen'}, but the next step the agent set could not be sent`, rec.why === null ? COMPACT_LABELS.stepNotSent : COMPACT_LABELS.refusedStepLost)
    this.deliver(id, this.texts.stepNotTaken(rec.then, rec.why))
  }

  private async unknown(id: string, then: string, how: string): Promise<void> {
    this.eraseOwn(id, then)
    const reached = await this.reach(id, this.texts.hostChanged(then, how))
    if (reached === 'dropped') return
    const outcome = { turn: 'the agent was woken with its next step', note: 'the agent was told its next step', held: 'the agent is told its next step at its next input' }[reached]
    this.host.notice(id, `Centralu restarted while a compaction was asked for (${how}): ${outcome}`, COMPACT_LABELS.restarted)
  }

  private async reach(id: string, text: string): Promise<'turn' | 'note' | 'held' | 'dropped'> {
    if (!this.stopped && this.host.ready(id)) {
      try {
        const step = await this.goOn(id, text, 'Centralu told the agent to go on: it restarted while a compaction was asked for', COMPACT_LABELS.wentOnAfterRestart)
        if (step !== 'withdrawn') return step === 'sent' ? 'turn' : step
      } catch {}
    }
    if (!this.stopped) {
      try {
        if (await this.host.nudge(id, text)) return 'note'
      } catch {}
    }
    this.hold(id, text)
    return 'held'
  }

  private deliver(id: string, text: string): void {
    if (this.stopped) return this.hold(id, text)
    const hold = (): void => this.hold(id, text)
    try {
      const took = this.host.nudge(id, text)
      if (took === true) return
      if (took === false) return hold()
      void took.then((ok) => (ok ? undefined : hold()), hold)
    } catch {
      hold()
    }
  }

  private askAfter(id: string): void {
    if (this.doneAsked.has(id)) return
    this.doneAsked.add(id)
    void this.host.addedAfter(id)?.then((added) => {
      if (added && this.host.session(id)) this.deliver(id, withHookText(this.texts.compacted, added))
    })
  }

  takeHeld(id: string): string[] {
    const notes = this.owed.get(id) ?? []
    this.owed.delete(id)
    if (notes.length > 0) this.host.keep.writeNotes(id, [])
    return notes
  }

  private hold(id: string, text: string): void {
    const notes = [...(this.owed.get(id) ?? []), text].slice(-3)
    this.owed.set(id, notes)
    try {
      this.host.keep.writeNotes(id, notes)
    } catch {}
  }

  recover(only?: (sessionId: string) => boolean): void {
    if (this.stopped) return
    for (const m of this.host.sessions()) {
      if (only && !only(m.id)) continue
      if (this.pending.has(m.id) || this.compacting.has(m.id)) continue
      let rec: StoredThen | null = null
      let notes: string[] = []
      try {
        rec = this.host.keep.read(m.id)
        notes = this.host.keep.notes(m.id)
      } catch (err) {
        console.error(`[compact] ${m.id.slice(0, 8)}: could not read what a host swap kept: ${err instanceof Error ? err.message : String(err)}`)
        continue
      }
      if (notes.length > 0 && !this.owed.has(m.id)) this.owed.set(m.id, notes)
      if (rec) this.resume(m, rec)
      if (this.owed.has(m.id)) this.flushOwed(m.id)
    }
  }

  private resume(m: SessionInfo, rec: StoredThen): void {
    const id = m.id
    if (this.now() - rec.at > THEN_KEEP_MS) return this.tell(id, rec.then, `it was kept for more than ${durationText(THEN_KEEP_MS)} without going on, and what it followed is long past`, rec.stage === 'compacted' && rec.why === null)
    if (rec.stage === 'compacted' || rec.stage === 'refused') {
      if (this.host.ready(id) && this.queuedNow(id) !== true) void this.sendThen(id, rec)
      else this.keepHeld(id, rec)
    } else void this.unknown(id, rec.then, rec.stage === 'sending' ? 'it was being sent' : rec.stage === 'asked' ? 'the turn had not ended' : 'the compact was sent and not yet reported done')
  }

  private keepHeld(id: string, rec: StoredThen): void {
    this.compacting.set(id, { sentAt: this.now(), started: true, compacted: true, ended: true, then: rec.then, refused: rec.why, focusAside: rec.focusAside, ahead: rec.ahead })
  }

  private flushOwed(id: string): void {
    const notes = this.owed.get(id)
    if (!notes) return
    this.owed.delete(id)
    try {
      this.host.keep.writeNotes(id, [])
    } catch {}
    for (const text of notes) this.deliver(id, text)
  }

  private markRest(id: string): void {
    if (this.isIdle(id)) this.restSince.set(id, this.now())
    else this.restSince.delete(id)
  }

  private isIdle(id: string): boolean {
    try {
      return this.host.idle(id).idle === true
    } catch {
      return false
    }
  }

  private cardOpen(id: string): boolean {
    try {
      const idle = this.host.idle(id)
      return !idle.idle && (idle.reason === 'approval' || idle.reason === 'question')
    } catch {
      return false
    }
  }

  private fire(id: string, focus: string | null, tool: ToolName, then: string | null = null): void {
    const text = this.host.command(id, tool, focus)
    if (text === null) {
      if (then) this.refuseRequest(id, then, 'this tool has no compact command')
      return
    }
    this.refusedUnread.delete(id)
    const focusAside = focus !== null && text === this.host.command(id, tool, null) ? focus : null
    try {
      const entry: Compacting = { sentAt: this.now(), started: false, compacted: false, ended: false, then, refused: null, focusAside, ahead: false }
      this.compacting.set(id, entry)
      this.stage(id, entry, 'sent')
      this.host.send(id, text)
    } catch (err) {
      this.compacting.delete(id)
      if (then) this.refuseRequest(id, then, 'the compaction could not be sent')
      console.error(`[compact] ${id.slice(0, 8)}: could not send the compaction: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  sweep(): string[] {
    const now = this.now()
    const setting = this.host.setting()
    const sent: string[] = []
    for (const [id, c] of this.compacting) if (c.then && !c.compacted && now - c.sentAt >= COMPACT_STALE_MS) this.refuseFlight(id, c, 'the tool never reported the compaction')
    for (const [id, c] of this.compacting) if (c.ended && c.then && !this.settling.has(id)) this.settleThen(id, c)
    for (const m of this.host.sessions()) {
      if (this.pending.get(m.id)?.held) this.releaseHeld(m.id, m)
      if (!this.due(m, setting, now)) continue
      this.fire(m.id, null, m.tool)
      if (this.compacting.has(m.id)) sent.push(m.id)
    }
    return sent
  }

  private due(m: SessionInfo, setting: AutoCompact, now: number): boolean {
    if (!m.live || !this.host.running(m.id) || !this.isIdle(m.id)) {
      this.restSince.delete(m.id)
      return false
    }
    const since = this.restSince.get(m.id)
    if (since === undefined) {
      this.restSince.set(m.id, now)
      return false
    }
    if (!setting.controlled || this.pending.has(m.id)) return false
    const c = this.compacting.get(m.id)
    if (c && (c.ended || now - c.sentAt < COMPACT_STALE_MS)) return false
    if (now - since < IDLE_COMPACT_MINUTES * 60_000) return false
    const ctx = m.context
    if (!ctx || ctx.window <= 0 || this.bases.get(m.id)?.unread) return false
    const window = this.host.window(m)
    if (window === null || window <= 0) return false
    return ctx.used >= this.floor(m.id) && ctx.used >= window * setting.idleShare
  }

  start(): void {
    if (this.timer) return
    this.stopped = false
    this.timer = setInterval(() => this.sweepSafely(), SWEEP_MS)
    this.timer.unref?.()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    for (const t of this.waits.values()) clearTimeout(t)
    this.waits.clear()
    for (const t of this.settling.values()) clearTimeout(t)
    this.settling.clear()
    this.owed.clear()
  }

  private sweepSafely(): void {
    try {
      this.sweep()
    } catch (err) {
      console.error(`[compact] sweep failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  forget(id: string): void {
    this.settle(id)
    this.late.delete(id)
    this.compacting.delete(id)
    this.restSince.delete(id)
    this.wasBusy.delete(id)
    this.read.delete(id)
    this.lastRequest.delete(id)
    this.bases.delete(id)
    this.owed.delete(id)
    this.doneAsked.delete(id)
    const step = this.stepping.get(id)
    if (step) step.forgotten = true
    this.stepping.delete(id)
    this.refusedUnread.delete(id)
    this.stopSettling(id)
    this.erase(id)
    try {
      this.host.keep.writeNotes(id, [])
    } catch {}
  }
}
