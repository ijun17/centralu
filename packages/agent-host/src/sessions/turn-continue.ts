import { durationText } from '../timing.js'
import { errorMessage, type NormalizedEvent, type SessionInfo, type ToolName } from '@cc/protocol'
import { LIMIT_NOTE, NETWORK_NOTE, RETRY_NOTE } from '../adapters/input-receipts.js'
import { RATE_LIMITED, RETRY_LATER_REASONS, SERVER_OVERLOADED, type RetryLaterReason } from '../adapters/overloaded.js'
import { inTurn } from '../idle.js'
import type { HostUpdates, Stopped } from '../updates/port.js'
import { UPDATE_CONTINUE_LINE, UPDATE_TASKS_LINE } from './interruptions.js'
import type { SessionTexts } from './session-texts.js'
import type { SessionCore } from './session-core.js'

export const DELAYS_MS = [30_000, 120_000, 300_000, 600_000] as const

export type ContinueCause = 'overloaded' | 'network' | 'limit' | 'update'
type StopCause = Exclude<ContinueCause, 'overloaded' | 'update'>

export const MAX_TRIES: Record<Exclude<ContinueCause, 'update'>, number> = { overloaded: DELAYS_MS.length, network: 5, limit: 3 }

const CONTINUE_NOTES: Record<Exclude<ContinueCause, 'update'>, Omit<ContinueNote, 'cause'>> = {
  overloaded: { text: RETRY_NOTE, line: '', label: 'retry' },
  network: { text: NETWORK_NOTE, line: 'The network is back, so Centralu continued this turn.', label: 'continue' },
  limit: { text: LIMIT_NOTE, line: 'The usage limit reset, so Centralu continued this turn.', label: 'continue' },
}

type ContinueNote = { cause: ContinueCause; text: string; line: string; label: string }

export const UPDATE_WAKES_AT_ONCE = 3
export const UPDATE_SLOT_MS = 120_000

export type UpdateCut = { sessionId: string; turn: boolean; stopped: Stopped | null }
type UpdateWait = UpdateCut & { phase: 'queued' | 'sending' | 'waking'; settled?: boolean; slot?: ReturnType<typeof setTimeout> }
export type UpdateStep = 'going' | 'sent' | 'dropped' | 'failed' | 'left'

const ANSWERED = new Set<NormalizedEvent['type']>(['message_delta', 'reasoning_delta', 'tool_call', 'usage_update', 'approval_request', 'question_request', 'error', 'limit_reached', 'session_deleted'])
const wakeEnded = (e: NormalizedEvent): boolean => ANSWERED.has(e.type) || (e.type === 'state_change' && e.state !== 'working') || (e.type === 'session_live' && !e.live)

export const RESET_MARGIN_MS = 60_000
const NO_RESET_RETRY_MS = 30 * 60_000
export const PROBE_STEPS_MS = [15_000, 30_000, 60_000, 120_000, 300_000] as const
export const STAGGER_MS = 5_000
export const TICK_MS = 5_000
const SLEPT_MS = 30_000
export const MAX_FAILED_PROBES = 80
const UNREACHABLE_WORDS = "Centralu could not reach this tool's API for hours, so it does not continue this turn by itself. Send a message to go on."

type Probe = { step: number; next: number; out: boolean; failed: number }

export type TurnContinueHost = {
  readonly updates: Pick<HostUpdates, 'updateNote'>
  readonly texts: Pick<SessionTexts, 'retryEnded'>
  meta: SessionCore['meta']
  writeSession: SessionCore['writeSession']
  leaving(): boolean
  compactTurn(sessionId: string): boolean
  running(sessionId: string): boolean
  settings(): Record<StopCause, boolean>
  reachable(tool: ToolName): Promise<boolean>
  deliverMail(sessionId: string, input: { text: string; quiet: boolean; line: string; label: string; skipLine(): boolean }, gate: { leaving(): boolean; atRest(): boolean }): Promise<void>
  leavingForUpdate(): boolean
  notAtRest(err: unknown): boolean
  note(e: NormalizedEvent): void
  changed(m: SessionInfo): void
  updateStep(cut: UpdateCut, step: UpdateStep, err?: unknown): void
}

type RetrySend = { live(): boolean; handed(): void }

export type RetryPhase = 'waiting' | 'sending' | 'handed'

type Held = { timer: ReturnType<typeof setTimeout> | null; message: string; phase: RetryPhase }

const RETRY_NOW: Record<RetryLaterReason, string> = {
  [SERVER_OVERLOADED]: "The model's servers are at capacity",
  [RATE_LIMITED]: 'The provider is limiting how often requests are sent',
}
const isRetryLater = (reason: unknown): reason is RetryLaterReason => RETRY_LATER_REASONS.some((r) => r === reason)
const retryReason = (data: unknown): RetryLaterReason | null => {
  const reason = typeof data === 'object' && data !== null ? (data as { reason?: unknown }).reason : undefined
  return isRetryLater(reason) ? reason : null
}
type StopWait = { cause: StopCause; tool: ToolName; at?: number; reset?: number; tries: number; phase: 'waiting' | 'due' | 'sending' }

export class TurnContinue {
  private readonly heldTries = new Map<string, number>()
  private readonly held = new Map<string, Held>()
  private readonly stopTries = new Map<string, { cause: StopCause; n: number }>()
  private readonly stops = new Map<string, StopWait>()
  private readonly probes = new Map<ToolName, Probe>()
  private readonly slots = new Map<ToolName, number>()
  private readonly updates = new Map<string, UpdateWait>()
  private ticker: ReturnType<typeof setInterval> | null = null
  private lastTick = 0

  constructor(private readonly host: TurnContinueHost) {}

  private send(id: string, note: ContinueNote, gate: RetrySend): Promise<void> {
    const skipLine = () => !note.line || (note.cause === 'update' && this.host.leavingForUpdate())
    return this.host
      .deliverMail(id, { text: note.text, quiet: false, line: note.line, label: note.label, skipLine }, {
        leaving: () => this.host.leaving(),
        atRest: () => {
          const stands = gate.live() && (note.cause === 'update' || inTurn(this.host.meta.get(id)?.state ?? 'idle') === (note.cause === 'overloaded'))
          if (stands) gate.handed()
          return stands
        },
      })
      .catch((err: unknown) => {
        if (!this.host.notAtRest(err)) throw err
      })
  }

  hold(e: Extract<NormalizedEvent, { type: 'error' }>): NormalizedEvent {
    const id = e.sessionId
    const reason = retryReason(e.error.data)
    if (!id || !reason) return e
    const m = this.host.meta.get(id)
    if (!m || !inTurn(m.state) || this.host.leaving() || this.host.compactTurn(id) || this.held.get(id)?.phase === 'waiting') return e
    const tries = this.heldTries.get(id) ?? 0
    if (tries >= DELAYS_MS.length) {
      this.heldTries.delete(id)
      this.held.delete(id)
      return { ...e, error: { ...e.error, message: `${e.error.message}\n${this.host.texts.retryEnded({ how: 'spent', tries, reason })}` } }
    }
    const wait = DELAYS_MS[tries] ?? 0
    this.heldTries.set(id, tries + 1)
    const entry: Held = { timer: null, message: e.error.message, phase: 'waiting' }
    entry.timer = setTimeout(() => void this.fireHeld(id, entry), wait)
    entry.timer.unref?.()
    this.held.set(id, entry)
    return {
      type: 'notice',
      sessionId: id,
      level: 'warning',
      from: 'Centralu',
      label: 'retry',
      text: `${RETRY_NOW[reason]}, which is not your usage limit. Centralu retries this turn in ${durationText(wait)} (retry ${tries + 1} of ${DELAYS_MS.length}). Stop cancels it.`,
    }
  }

  armAfter(e: NormalizedEvent, m: SessionInfo, endedTurn: boolean): void {
    const i = m.interruption
    if (!endedTurn && e.type === 'limit_reached') return this.retime(m)
    if (!endedTurn || (i?.reason !== 'network' && i?.reason !== 'limit')) return
    const cause = i.reason
    if (!this.host.settings()[cause] || (e.type === 'limit_reached' ? e.credits : m.limit?.credits) || this.host.leaving() || this.host.compactTurn(m.id)) return
    const run = this.stopTries.get(m.id)
    const tries = run?.cause === cause ? run.n : 0
    if (tries >= MAX_TRIES[cause]) {
      this.stopTries.delete(m.id)
      i.gaveUpAfter = tries
      return
    }
    const now = Date.now()
    const at = cause === 'limit' ? continueAt(i.resetAt, now) : undefined
    i.autoContinue = at === undefined ? { tries } : { at, tries }
    this.wait(m.id, { cause, tool: m.tool, at, ...(cause === 'limit' && i.resetAt !== undefined ? { reset: i.resetAt } : {}), tries, phase: 'waiting' })
  }

  private retime(m: SessionInfo): void {
    const i = m.interruption
    const w = this.stops.get(m.id)
    if (i?.reason !== 'limit' || !i.autoContinue || i.resetAt === undefined || w?.cause !== 'limit' || w.phase !== 'waiting' || w.reset === i.resetAt) return
    w.at = continueAt(i.resetAt, Date.now())
    w.reset = i.resetAt
    i.autoContinue = { ...i.autoContinue, at: w.at }
  }

  restore(sessions: Iterable<SessionInfo>): void {
    for (const m of sessions) {
      const i = m.interruption
      const a = i?.autoContinue
      if (!a || (i.reason !== 'network' && i.reason !== 'limit')) continue
      this.stopTries.set(m.id, { cause: i.reason, n: a.tries })
      this.wait(m.id, { cause: i.reason, tool: m.tool, at: a.at, ...(i.resetAt !== undefined ? { reset: i.resetAt } : {}), tries: a.tries, phase: 'waiting' })
    }
  }

  observe(e: NormalizedEvent): void {
    const id = e.sessionId
    if (!id) return
    const u = this.updates.get(id)
    if (u?.phase === 'waking' && wakeEnded(e)) this.endUpdate(id, u, null)
    else if (u && e.type === 'session_deleted') this.endUpdate(id, u, 'dropped')
    if (e.type === 'turn_complete' || e.type === 'error' || e.type === 'limit_reached' || e.type === 'session_deleted' || (e.type === 'state_change' && e.state !== 'working')) this.cancelHeld(id)
    if (e.type === 'state_change' && e.state === 'working' && this.held.get(id)?.phase === 'waiting') this.cancelHeld(id)
    if (e.type === 'session_deleted') this.dropStop(id)
    if (e.type === 'state_change' && e.state === 'working' && this.stops.has(id)) this.dropStop(id)
    if (e.type === 'limit_reached' && e.credits && this.stops.get(id)?.cause === 'limit') this.stopContinue(id)
    if (e.type !== 'turn_complete') return
    this.stopTries.delete(id)
    const tool = this.host.meta.get(id)?.tool
    if (tool && this.probes.has(tool)) this.release(tool, 'network')
  }

  stands(sessionId: string): boolean {
    return this.held.get(sessionId)?.phase === 'waiting'
  }

  waitsToContinue(sessionId: string): boolean {
    const u = this.updates.get(sessionId)
    return this.stops.has(sessionId) || this.held.has(sessionId) || (!!u && u.phase !== 'waking' && !!u.turn)
  }

  cancel(sessionId: string): RetryPhase | null {
    this.stopContinue(sessionId)
    const u = this.updates.get(sessionId)
    const cut = !!u && u.phase !== 'waking' && u.turn
    if (cut) this.endUpdate(sessionId, u, 'dropped')
    return this.cancelHeld(sessionId) ?? (cut ? 'waiting' : null)
  }

  supersede(sessionId: string): string | null {
    const u = this.updates.get(sessionId)
    if (u?.phase === 'queued') void this.fireUpdate(sessionId, u)
    this.stopContinue(sessionId)
    const w = this.held.get(sessionId)
    if (w?.phase === 'handed') {
      this.heldTries.delete(sessionId)
      this.held.delete(sessionId)
      return null
    }
    this.cancelHeld(sessionId)
    return w?.message ?? null
  }

  lost(sessionId: string, message: string): void {
    if (!inTurn(this.host.meta.get(sessionId)?.state ?? 'idle')) return
    this.host.note(failure(sessionId, `${message}\n${this.host.texts.retryEnded({ how: 'preempted' })}`))
  }

  stopContinue(sessionId: string): boolean {
    this.stopTries.delete(sessionId)
    return this.dropStop(sessionId)
  }

  personContinues(sessionId: string): void {
    const i = this.host.meta.get(sessionId)?.interruption
    if (!this.stops.has(sessionId) || !i?.autoContinue || (i.reason !== 'network' && i.reason !== 'limit')) return
    this.stopTries.delete(sessionId)
    this.dropStop(sessionId)
  }

  private endRun(sessionId: string): boolean {
    const first = (this.stopTries.get(sessionId)?.n ?? 0) === 0
    this.stopTries.delete(sessionId)
    return first
  }

  settingsChanged(): void {
    const on = this.host.settings()
    for (const [id, w] of [...this.stops]) if (!on[w.cause] && w.phase !== 'sending') this.stopContinue(id)
  }

  forget(sessionId: string): void {
    this.stopContinue(sessionId)
    this.cancelHeld(sessionId)
    const u = this.updates.get(sessionId)
    if (u && u.phase !== 'waking') this.endUpdate(sessionId, u, 'dropped')
  }

  stopAll(): void {
    for (const [id, w] of [...this.held]) {
      this.cancelHeld(id)
      if (w.phase === 'handed') continue
      this.host.note(failure(id, `${w.message}\n${this.host.texts.retryEnded({ how: 'restarted' })}`))
    }
    this.stops.clear()
    for (const w of this.updates.values()) if (w.slot) clearTimeout(w.slot)
    this.updates.clear()
    this.idle()
  }

  private cancelHeld(sessionId: string): RetryPhase | null {
    this.heldTries.delete(sessionId)
    const w = this.held.get(sessionId)
    if (!w) return null
    if (w.timer) clearTimeout(w.timer)
    this.held.delete(sessionId)
    return w.phase
  }

  private dropStop(sessionId: string): boolean {
    const had = this.stops.delete(sessionId)
    const m = this.host.meta.get(sessionId)
    const i = m?.interruption
    if (m && i?.autoContinue) {
      const { autoContinue: _, ...stop } = i
      this.host.writeSession(m, { interruption: stop })
      this.host.changed(m)
    }
    if (!this.stops.size) this.idle()
    return had
  }

  private wait(sessionId: string, w: StopWait): void {
    this.stops.set(sessionId, w)
    if (w.cause === 'network' && !this.probes.has(w.tool)) {
      const step = Math.min(w.tries, PROBE_STEPS_MS.length - 1)
      this.probes.set(w.tool, { step, next: Date.now() + (PROBE_STEPS_MS[step] ?? PROBE_STEPS_MS[0]), out: false, failed: 0 })
    }
    if (this.ticker) return
    this.lastTick = Date.now()
    this.ticker = setInterval(() => this.tick(), TICK_MS)
    this.ticker.unref?.()
  }

  private idle(): void {
    if (this.ticker) clearInterval(this.ticker)
    this.ticker = null
    this.probes.clear()
  }

  private tick(): void {
    const now = Date.now()
    const slept = now - this.lastTick > TICK_MS + SLEPT_MS
    this.lastTick = now
    for (const [id, w] of this.stops) if (w.cause === 'limit' && w.phase === 'waiting' && (w.at ?? 0) <= now) this.due(id, w)
    for (const [tool, p] of this.probes) {
      if (![...this.stops.values()].some((w) => w.tool === tool && w.cause === 'network')) {
        this.probes.delete(tool)
        continue
      }
      if (!p.out && (slept || now >= p.next)) void this.probe(tool, p)
    }
  }

  private async probe(tool: ToolName, p: Probe): Promise<void> {
    p.out = true
    const up = await this.host.reachable(tool)
    p.out = false
    if (this.probes.get(tool) !== p) return
    if (up) return this.release(tool, 'network')
    if (++p.failed >= MAX_FAILED_PROBES) return this.unreachable(tool)
    p.step = Math.min(p.step + 1, PROBE_STEPS_MS.length - 1)
    p.next = Date.now() + (PROBE_STEPS_MS[p.step] ?? PROBE_STEPS_MS[0])
  }

  private unreachable(tool: ToolName): void {
    this.probes.delete(tool)
    for (const [id, w] of [...this.stops]) {
      if (w.tool !== tool || w.cause !== 'network' || w.phase !== 'waiting') continue
      this.stopContinue(id)
      this.host.note({ type: 'notice', sessionId: id, level: 'warning', from: 'Centralu', label: 'continue', text: UNREACHABLE_WORDS })
    }
  }

  private release(tool: ToolName, cause: StopCause): void {
    if (cause === 'network') this.probes.delete(tool)
    for (const [id, w] of this.stops) if (w.tool === tool && w.cause === cause && w.phase === 'waiting') this.due(id, w)
  }

  private due(id: string, w: StopWait): void {
    w.phase = 'due'
    const now = Date.now()
    const slot = Math.max(now, this.slots.get(w.tool) ?? 0)
    this.slots.set(w.tool, slot + STAGGER_MS)
    if (slot <= now) return void this.fireStop(id, w)
    const timer = setTimeout(() => void this.fireStop(id, w), slot - now)
    timer.unref?.()
  }

  private async fireStop(id: string, w: StopWait): Promise<void> {
    if (this.stops.get(id) !== w || this.host.leaving()) return
    w.phase = 'sending'
    const run = this.stopTries.get(id)
    const n = (run?.cause === w.cause ? run.n : 0) + 1
    this.stopTries.set(id, { cause: w.cause, n })
    let handed = false
    const standing = () => this.stops.get(id) === w
    const live = () => standing() && this.host.settings()[w.cause]
    try {
      await this.send(id, { cause: w.cause, ...CONTINUE_NOTES[w.cause] }, {
        live,
        handed: () => {
          handed = true
          this.dropStop(id)
        },
      })
    } catch (err) {
      const words = `Centralu could not continue this turn: ${errorMessage(err)}`
      if (handed) {
        this.stopTries.delete(id)
        this.host.note({ type: 'notice', sessionId: id, level: 'warning', from: 'Centralu', label: 'continue', text: words })
        return
      }
      if (!standing()) return
      this.stopContinue(id)
      this.host.note({ type: 'notice', sessionId: id, level: 'warning', from: 'Centralu', label: 'continue', text: words })
      return
    }
    if (standing()) this.stopContinue(id)
  }

  wakeAfterUpdate(cuts: readonly UpdateCut[]): void {
    for (const c of [...cuts.filter((c) => c.turn), ...cuts.filter((c) => !c.turn)]) if (!this.updates.has(c.sessionId)) this.updates.set(c.sessionId, { ...c, phase: 'queued' })
    if (this.updates.size) setTimeout(() => this.pump(), 0)
  }

  unanswered(): UpdateCut[] {
    return [...this.updates.values()].filter((w) => w.phase === 'waking').map(({ sessionId, turn, stopped }) => ({ sessionId, turn, stopped }))
  }

  private pump(): void {
    if (this.host.leaving()) return
    for (const [id, w] of [...this.updates]) {
      if (w.phase !== 'queued' || this.updates.get(id) !== w) continue
      if ([...this.updates.values()].filter((x) => x.phase !== 'queued').length >= UPDATE_WAKES_AT_ONCE) return
      void this.fireUpdate(id, w)
    }
  }

  private endUpdate(id: string, w: UpdateWait, step: UpdateStep | null, err?: unknown): void {
    if (this.updates.get(id) === w) this.updates.delete(id)
    if (w.slot) clearTimeout(w.slot)
    if (step) this.settle(w, step, err)
    this.pump()
  }

  private async fireUpdate(id: string, w: UpdateWait): Promise<void> {
    if (this.host.leaving()) return
    const m = this.host.meta.get(id)
    if (!m || (w.turn && !inTurn(m.state))) return this.endUpdate(id, w, 'dropped')
    w.phase = 'sending'
    this.host.updateStep(w, 'going')
    const live = () => this.updates.get(id) === w && (!w.turn || inTurn(this.host.meta.get(id)?.state ?? 'idle'))
    let handed = false
    const note = { cause: 'update' as const, text: this.host.updates.updateNote(w.turn, w.stopped), line: w.turn ? UPDATE_CONTINUE_LINE : UPDATE_TASKS_LINE, label: 'update' }
    try {
      await this.send(id, note, {
        live,
        handed: () => {
          handed = true
          w.phase = 'waking'
          w.slot = setTimeout(() => this.endUpdate(id, w, null), UPDATE_SLOT_MS)
          w.slot.unref?.()
        },
      })
    } catch (err) {
      if (this.host.leaving()) return this.host.updateStep(w, 'left')
      if (!w.settled) this.endUpdate(id, w, this.host.meta.get(id) === m ? 'failed' : 'dropped', err)
      return
    }
    if (this.host.leaving()) return
    if (handed) this.settle(w, 'sent')
    else if (!w.settled) this.endUpdate(id, w, 'dropped')
  }

  private settle(w: UpdateWait, step: UpdateStep, err?: unknown): void {
    if (w.settled) return
    w.settled = true
    this.host.updateStep(w, step, err)
  }

  private async fireHeld(id: string, w: Held): Promise<void> {
    if (this.held.get(id) !== w) return
    w.phase = 'sending'
    const live = () => this.held.get(id) === w
    try {
      if (!this.host.running(id)) throw new Error('the session has no process left to continue it in')
      await this.send(id, { cause: 'overloaded', ...CONTINUE_NOTES.overloaded }, { live, handed: () => { w.phase = 'handed' } })
    } catch (err) {
      if (!live()) return
      this.cancelHeld(id)
      this.host.note(failure(id, `${w.message}\n${this.host.texts.retryEnded({ how: 'failed', error: errorMessage(err) })}`))
      return
    }
    if (live()) this.held.delete(id)
  }
}

function continueAt(reset: number | undefined, now: number): number {
  return reset !== undefined ? Math.max(reset, now) + RESET_MARGIN_MS : now + NO_RESET_RETRY_MS
}

function failure(sessionId: string, message: string): NormalizedEvent {
  return { type: 'error', sessionId, error: { code: 'internal', message, retryable: true } }
}

