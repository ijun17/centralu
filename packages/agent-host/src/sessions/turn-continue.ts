import { durationText } from '../timing.js'
import { LIMIT_NOTE, NETWORK_NOTE, RETRY_NOTE, SIGN_IN_NOTE } from '../adapters/input-receipts.js'
import { RATE_LIMITED, retryLaterOf, SERVER_OVERLOADED, type RetryLaterReason } from '../adapters/overloaded.js'
import { inTurn } from '../idle.js'
import { autoContinueOf, errorMessage, UPDATE_LABEL, type Interruption, type NormalizedEvent, type SessionInfo, type ToolName } from '@cc/protocol'
import type { HostTenure, SessionEvents, SessionProcesses } from './port.js'
import type { ToolSignIns } from '../tool-sign-ins.js'
import type { Stopped } from '../updates/port.js'
import { apiAnswers } from './api-answers.js'
import type { SessionContext } from './context/port.js'
import type { SessionsModules } from './other-modules.js'
import { UPDATE_CONTINUE_LINE, UPDATE_TASKS_LINE, continuedCause, limitSaid, unseenFrom, type StopCause } from './interruptions.js'
import type { SessionTexts } from './session-texts.js'
import type { SessionCore, SessionTable } from './session-core.js'

export const DELAYS_MS = [30_000, 120_000, 300_000, 600_000] as const

export type ContinueCause = 'overloaded' | 'update' | StopCause
type ProbedCause = Exclude<StopCause, 'limit'>

export const MAX_TRIES: Record<Exclude<ContinueCause, 'update'>, number> = { overloaded: DELAYS_MS.length, network: 5, limit: 3, sign_in: 3 }

const CONTINUE_NOTES: Record<Exclude<ContinueCause, 'update'>, Omit<ContinueNote, 'cause'>> = {
  overloaded: { text: RETRY_NOTE, line: '', label: 'retry' },
  network: { text: NETWORK_NOTE, line: 'The network is back, so Centralu continued this turn.', label: 'continue' },
  limit: { text: LIMIT_NOTE, line: 'The usage limit reset, so Centralu continued this turn.', label: 'continue' },
  sign_in: { text: SIGN_IN_NOTE, line: 'The sign-in works again, so Centralu continued this turn.', label: 'continue' },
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
const PROBES_BEFORE_GIVING_UP: Record<ProbedCause, number> = { network: MAX_FAILED_PROBES, sign_in: Infinity }
const UNREACHABLE_WORDS = "Centralu could not reach this tool's API for hours, so it does not continue this turn by itself. Send a message to go on."

type Probe = { tool: ToolName; cause: ProbedCause; step: number; next: number; out: boolean; failed: number }

export type TurnContinueHost = Pick<SessionCore, 'adapters' | 'emit' | 'meta' | 'store' | 'writeSession'> & Pick<SessionTable, 'isLive'> & { readonly sessionTexts: Pick<SessionTexts, 'retryEnded'> }

export type TurnContinueOwn = {
  readonly context: Pick<SessionContext, 'selfCompaction'>
  readonly events: Pick<SessionEvents, 'deliverMail' | 'onEvent'>
  readonly tenure: Pick<HostTenure, 'disposing' | 'leavingForUpdate' | 'updateStep'>
  readonly processes: Pick<SessionProcesses, 'sleepSession'>
  readonly signIns: Pick<ToolSignIns, 'signedInAgain'>
}

type RetrySend = { live(): boolean; handed(): void }

export type RetryPhase = 'waiting' | 'sending' | 'handed'

type Held = { timer: ReturnType<typeof setTimeout> | null; message: string; phase: RetryPhase }

const RETRY_NOW: Record<RetryLaterReason, string> = {
  [SERVER_OVERLOADED]: "The model's servers are at capacity",
  [RATE_LIMITED]: 'The provider is limiting how often requests are sent',
}
type StopWait = { cause: StopCause; tool: ToolName; at?: number; reset?: number; tries: number; phase: 'waiting' | 'due' | 'sending' | 'handed' }

const endsHanded = (e: NormalizedEvent): boolean => e.type === 'error' || (e.type === 'session_live' && !e.live)

export class TurnContinue {
  private readonly heldTries = new Map<string, number>()
  private readonly held = new Map<string, Held>()
  private readonly stopTries = new Map<string, { cause: StopCause; n: number }>()
  private readonly stops = new Map<string, StopWait>()
  private readonly probes = new Set<Probe>()
  private readonly slots = new Map<ToolName, number>()
  private readonly updates = new Map<string, UpdateWait>()
  private ticker: ReturnType<typeof setInterval> | null = null
  private lastTick = 0

  constructor(
    private readonly host: TurnContinueHost,
    private readonly own: () => TurnContinueOwn,
    private readonly modules: () => Pick<SessionsModules, 'mail' | 'preferences' | 'updates'>,
  ) {}

  private settings(): Record<StopCause, boolean> {
    return autoContinueOf(this.modules().preferences.store.uiPreferences())
  }

  private async cleared({ tool, cause }: Probe): Promise<boolean> {
    if (cause === 'sign_in') return this.own().signIns.signedInAgain(tool)
    const url = await this.host.adapters.get(tool)?.apiUrl?.()
    return url ? apiAnswers(url) : true
  }

  private send(id: string, note: ContinueNote, gate: RetrySend, late?: (err: Error) => void): Promise<void> {
    const skipLine = () => !note.line || (note.cause === 'update' && this.own().tenure.leavingForUpdate())
    return this.own()
      .events.deliverMail(id, { text: note.text, line: note.line, label: note.label, skipLine }, {
        leaving: () => this.own().tenure.disposing,
        atRest: () => {
          const stands = gate.live() && (note.cause === 'update' || inTurn(this.host.meta.get(id)?.state ?? 'idle') === (note.cause === 'overloaded'))
          if (stands) gate.handed()
          return stands
        },
      }, late)
      .catch((err: unknown) => {
        if (!(err instanceof this.modules().mail.MailNotAtRest)) throw err
      })
  }

  hold(e: Extract<NormalizedEvent, { type: 'error' }>): NormalizedEvent {
    const id = e.sessionId
    const reason = retryLaterOf(e.error.data)
    if (!id || !reason) return e
    const m = this.host.meta.get(id)
    if (!m || !inTurn(m.state) || this.own().tenure.disposing || this.own().context.selfCompaction.compactTurn(id) || this.held.get(id)?.phase === 'waiting') return e
    const tries = this.heldTries.get(id) ?? 0
    if (tries >= DELAYS_MS.length) {
      this.heldTries.delete(id)
      this.held.delete(id)
      return { ...e, error: { ...e.error, message: `${e.error.message}\n${this.host.sessionTexts.retryEnded({ how: 'spent', tries, reason })}` } }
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
    if (m.state === 'error' || m.state === 'limited') this.dropWaitingCut(m.id)
    if (e.type === 'state_change' && e.state === 'working') this.endWait(m.id)
    else if (this.stops.get(m.id)?.phase === 'handed' && endsHanded(e)) {
      this.endWait(m.id)
      if (m.interruption) this.host.writeSession(m, { interruption: unseenFrom(Date.now(), m.interruption) })
    }
    const i = m.interruption
    if (!endedTurn && e.type === 'limit_reached') return this.retime(m)
    const cause = continuedCause(i)
    if (!endedTurn || !i || !cause) return
    if (!this.settings()[cause] || limitSaid(e, m.limit).credits || this.own().tenure.disposing || this.own().context.selfCompaction.compactTurn(m.id)) return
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
      const cause = continuedCause(i)
      if (!a || !cause) continue
      this.stopTries.set(m.id, { cause, n: a.tries })
      this.wait(m.id, { cause, tool: m.tool, at: a.at, ...(i.resetAt !== undefined ? { reset: i.resetAt } : {}), tries: a.tries, phase: 'waiting' })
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
    if (limitSaid(e, null).credits && this.stops.get(id)?.cause === 'limit') this.stopContinue(id)
    if (e.type !== 'turn_complete') return
    this.stopTries.delete(id)
    const tool = this.host.meta.get(id)?.tool
    for (const p of this.probes) if (p.tool === tool && p.cause === 'network') this.release(p)
  }

  readonly heard = (e: NormalizedEvent): void => {
    if (e.type === 'tool_setup' && e.setup.state === 'ready') for (const p of this.probes) if (p.tool === e.tool && p.cause === 'sign_in') p.next = 0
  }

  stands(sessionId: string): boolean {
    return this.held.get(sessionId)?.phase === 'waiting'
  }

  cutTurnWaits(sessionId: string): boolean {
    return this.waitingCut(sessionId) !== null
  }

  cutTurnsStanding(): Set<string> {
    return new Set([...this.updates.values()].flatMap((u) => (u.turn ? [u.sessionId] : [])))
  }

  private waitingCut(sessionId: string): UpdateWait | null {
    const u = this.updates.get(sessionId)
    return u?.turn && u.phase !== 'waking' ? u : null
  }

  private dropWaitingCut(sessionId: string): boolean {
    const u = this.waitingCut(sessionId)
    if (u) this.endUpdate(sessionId, u, 'dropped')
    return u !== null
  }

  cancel(sessionId: string): RetryPhase | null {
    this.stopContinue(sessionId)
    const cut = this.dropWaitingCut(sessionId)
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
    this.own().events.onEvent(failure(sessionId, `${message}\n${this.host.sessionTexts.retryEnded({ how: 'preempted' })}`))
  }

  stopContinue(sessionId: string): boolean {
    this.stopTries.delete(sessionId)
    return this.stops.get(sessionId)?.phase !== 'handed' && this.dropStop(sessionId)
  }

  personContinues(sessionId: string): void {
    const i = this.host.meta.get(sessionId)?.interruption
    if (!this.stops.has(sessionId) || !i?.autoContinue || !continuedCause(i)) return
    this.stopTries.delete(sessionId)
    this.dropStop(sessionId)
  }

  private endRun(sessionId: string): boolean {
    const first = (this.stopTries.get(sessionId)?.n ?? 0) === 0
    this.stopTries.delete(sessionId)
    return first
  }

  settingsChanged(): void {
    const on = this.settings()
    for (const [id, w] of [...this.stops]) if (!on[w.cause] && w.phase !== 'sending') this.stopContinue(id)
  }

  forget(sessionId: string): void {
    this.stopTries.delete(sessionId)
    this.dropStop(sessionId)
    this.cancelHeld(sessionId)
    const u = this.updates.get(sessionId)
    if (u && u.phase !== 'waking') this.endUpdate(sessionId, u, 'dropped')
  }

  stopAll(): void {
    for (const [id, w] of [...this.held]) {
      this.cancelHeld(id)
      if (w.phase === 'handed') continue
      this.own().events.onEvent(failure(id, `${w.message}\n${this.host.sessionTexts.retryEnded({ how: 'restarted' })}`))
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

  private giveUp(sessionId: string, text: string): void {
    this.stopTries.delete(sessionId)
    this.dropStop(sessionId, true)
    this.own().events.onEvent({ type: 'notice', sessionId, level: 'warning', from: 'Centralu', label: 'continue', text })
  }

  private dropStop(sessionId: string, gaveUp = false): boolean {
    const had = this.endWait(sessionId)
    const m = had ? this.withoutWait(sessionId, (stop) => (gaveUp ? unseenFrom(Date.now(), stop) : stop)) : null
    if (m) this.host.emit({ type: 'interruption', sessionId, interruption: m.interruption ?? null })
    return had
  }

  private handOver(sessionId: string, w: StopWait): void {
    w.phase = 'handed'
    this.withoutWait(sessionId, (stop) => unseenFrom(stop.at, stop))
  }

  private withoutWait(sessionId: string, as: (stop: Interruption) => Interruption): SessionInfo | null {
    const m = this.host.meta.get(sessionId)
    if (!m?.interruption) return null
    const { autoContinue: _, ...stop } = m.interruption
    this.host.writeSession(m, { interruption: as(stop) })
    this.host.store.sessions.upsertSession(m)
    return m
  }

  private endWait(sessionId: string): boolean {
    const had = this.stops.delete(sessionId)
    if (!this.stops.size) this.idle()
    return had
  }

  private wait(sessionId: string, w: StopWait): void {
    this.stops.set(sessionId, w)
    const { cause, tool } = w
    if (cause !== 'limit' && ![...this.probes].some((p) => p.tool === tool && p.cause === cause)) {
      const step = Math.min(w.tries, PROBE_STEPS_MS.length - 1)
      this.probes.add({ tool, cause, step, next: Date.now() + (PROBE_STEPS_MS[step] ?? PROBE_STEPS_MS[0]), out: false, failed: 0 })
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
    for (const p of this.probes) {
      if (![...this.stops.values()].some((w) => w.tool === p.tool && w.cause === p.cause)) this.probes.delete(p)
      else if (!p.out && (slept || now >= p.next)) void this.probe(p)
    }
  }

  private async probe(p: Probe): Promise<void> {
    p.out = true
    const up = await this.cleared(p)
    p.out = false
    if (!this.probes.has(p)) return
    if (up) return this.release(p)
    if (++p.failed >= PROBES_BEFORE_GIVING_UP[p.cause]) return this.unreachable(p)
    p.step = Math.min(p.step + 1, PROBE_STEPS_MS.length - 1)
    p.next = Date.now() + (PROBE_STEPS_MS[p.step] ?? PROBE_STEPS_MS[0])
  }

  private unreachable(p: Probe): void {
    this.probes.delete(p)
    for (const [id, w] of [...this.stops]) {
      if (w.tool !== p.tool || w.cause !== p.cause || w.phase !== 'waiting') continue
      this.giveUp(id, UNREACHABLE_WORDS)
    }
  }

  private release(p: Probe): void {
    this.probes.delete(p)
    for (const [id, w] of this.stops) if (w.tool === p.tool && w.cause === p.cause && w.phase === 'waiting') this.due(id, w)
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
    if (this.stops.get(id) !== w || this.own().tenure.disposing) return
    w.phase = 'sending'
    const run = this.stopTries.get(id)
    const n = (run?.cause === w.cause ? run.n : 0) + 1
    this.stopTries.set(id, { cause: w.cause, n })
    let handed = false
    const standing = () => this.stops.get(id) === w
    const live = () => standing() && this.settings()[w.cause]
    const failed = (err: unknown) => `Centralu could not continue this turn: ${errorMessage(err)}`
    try {
      if (w.cause === 'sign_in') await this.own().processes.sleepSession(id)
      await this.send(id, { cause: w.cause, ...CONTINUE_NOTES[w.cause] }, {
        live,
        handed: () => {
          handed = true
          this.handOver(id, w)
        },
      }, (err) => standing() && this.giveUp(id, failed(err)))
    } catch (err) {
      if (standing() || (handed && !this.stops.has(id))) this.giveUp(id, failed(err))
      return
    }
    if (!handed && standing()) this.stopContinue(id)
  }

  queueAfterUpdate(cuts: readonly UpdateCut[]): void {
    for (const c of [...cuts.filter((c) => c.turn), ...cuts.filter((c) => !c.turn)]) if (!this.updates.has(c.sessionId)) this.updates.set(c.sessionId, { ...c, phase: 'queued' })
  }

  wakeAfterUpdate(): void {
    if (this.updates.size) setTimeout(() => this.pump(), 0)
  }

  unanswered(): UpdateCut[] {
    const atRest = (w: UpdateWait) => w.turn && !inTurn(this.host.meta.get(w.sessionId)?.state ?? 'idle')
    return [...this.updates.values()].filter((w) => w.phase === 'waking' || atRest(w)).map(({ sessionId, turn, stopped }) => ({ sessionId, turn, stopped }))
  }

  private pump(): void {
    if (this.own().tenure.disposing) return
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
    if (this.own().tenure.disposing) return
    const m = this.host.meta.get(id)
    if (!m) return this.endUpdate(id, w, 'dropped')
    w.phase = 'sending'
    this.own().tenure.updateStep(w, 'going')
    const live = () => this.updates.get(id) === w
    let handed = false
    const note = { cause: 'update' as const, text: this.modules().updates.updateNote(w.turn, w.stopped), line: w.turn ? UPDATE_CONTINUE_LINE : UPDATE_TASKS_LINE, label: UPDATE_LABEL }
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
      if (this.own().tenure.disposing) return this.own().tenure.updateStep(w, 'left')
      if (!w.settled) this.endUpdate(id, w, this.host.meta.get(id) === m ? 'failed' : 'dropped', err)
      return
    }
    if (this.own().tenure.disposing) return
    if (handed) this.settle(w, 'sent')
    else if (!w.settled) this.endUpdate(id, w, 'dropped')
  }

  private settle(w: UpdateWait, step: UpdateStep, err?: unknown): void {
    if (w.settled) return
    w.settled = true
    this.own().tenure.updateStep(w, step, err)
  }

  private async fireHeld(id: string, w: Held): Promise<void> {
    if (this.held.get(id) !== w) return
    w.phase = 'sending'
    const live = () => this.held.get(id) === w
    try {
      if (!this.host.isLive(id)) throw new Error('the session has no process left to continue it in')
      await this.send(id, { cause: 'overloaded', ...CONTINUE_NOTES.overloaded }, { live, handed: () => { w.phase = 'handed' } })
    } catch (err) {
      if (!live()) return
      this.cancelHeld(id)
      this.own().events.onEvent(failure(id, `${w.message}\n${this.host.sessionTexts.retryEnded({ how: 'failed', error: errorMessage(err) })}`))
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

