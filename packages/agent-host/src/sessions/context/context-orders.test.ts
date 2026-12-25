import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COMPACT_GROWTH_TOKENS, DEFAULT_AUTO_COMPACT, nextContext, nudgeShares, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import type { SessionHandle } from '../../adapters/contract.js'
import { inTurn, type SessionIdle } from '../../idle.js'
import { MINUTE_MS } from '../../kernel/time-constants.js'
import { forAllRuns, type Rng } from '../../property.test-helpers.js'
import type { HookAnswer } from '../hooks.js'
import { ESTIMATE_GAP_MS } from './context-meter.js'
import { wire, type ContextDeps, type SessionContext } from './index.js'
import { COMPACT_FLOOR_TOKENS, IDLE_COMPACT_MINUTES } from './self-compaction.js'
import { COMPACT_TEXTS, memorySettings } from './self-compaction.test-helpers.js'

const OWN_WINDOW = { 'opus-5': 400_000, 'opus-6': 500_000, 'sonnet-5': 350_000 } as const
const TOOLS_LIMIT = 295_000
const MOST = 290_000
const SETTING = { ...DEFAULT_AUTO_COMPACT, share: 0.6, idleShare: 0.3, nudgeFirst: 0.3 }
const LENGTH = 80
const LAST_TURNS = 50
const RUNS = 2_000
const GIVES_UP_MS = 30 * MINUTE_MS

type Resolved = keyof typeof OWN_WINDOW
type Name = 'opus' | 'sonnet'
type End = 'done' | 'stopped' | 'error' | 'limit'
type Reminder = 'first' | 'second'
type Turn = 'message' | 'compact' | 'then'
type Step =
  | { do: 'message' | 'begin' | 'refuse' | 'card' | 'gone' | 'reset' | 'blank' | 'letGo' | 'background' | 'byHand' | 'restart' | 'renamed' }
  | { do: 'work'; grow: number; ms: number }
  | { do: 'ask'; then: boolean }
  | { do: 'auto'; to: number }
  | { do: 'compacts'; to: number | null }
  | { do: 'read'; limit: boolean }
  | { do: 'end'; how: End; read: boolean }
  | { do: 'answer'; turn: boolean }
  | { do: 'back'; point: boolean }
  | { do: 'model'; name: Name }
  | { do: 'swap'; left: 'nothing' | 'limit' | 'window' }
  | { do: 'time'; ms: number }
  | { do: 'takes'; notes: 'now' | 'not now' | 'never' }
  | { do: 'hook'; asked: boolean }
  | { do: 'setting'; off: 'controlled' | 'nudge' | null }

const small = (r: Rng) => r.int(5_000, 140_000)
const STEPS: readonly (readonly [number, (r: Rng) => Step])[] = [
  [2, () => ({ do: 'message' })],
  [14, () => ({ do: 'begin' })],
  [16, (r) => ({ do: 'work', grow: r.int(0, 70_000), ms: r.pick([0, 1_000, 4_000]) })],
  [8, (r) => ({ do: 'ask', then: r.bool(0.8) })],
  [2, (r) => ({ do: 'auto', to: small(r) })],
  [1, () => ({ do: 'byHand' })],
  [6, (r) => ({ do: 'compacts', to: r.bool(0.85) ? small(r) : null })],
  [5, (r) => ({ do: 'read', limit: r.bool(0.3) })],
  [8, (r) => ({ do: 'end', how: r.pick(['done', 'done', 'done', 'done', 'done', 'stopped', 'error', 'limit']), read: r.bool() })],
  [1, () => ({ do: 'refuse' })],
  [2, () => ({ do: 'card' })],
  [2, (r) => ({ do: 'answer', turn: r.bool() })],
  [1, () => ({ do: 'gone' })],
  [8, (r) => ({ do: 'back', point: r.bool(0.8) })],
  [1, (r) => ({ do: 'swap', left: r.pick(['nothing', 'nothing', 'limit', 'window']) })],
  [1, () => ({ do: 'reset' })],
  [2, () => ({ do: 'blank' })],
  [5, (r) => ({ do: 'time', ms: r.pick([300, 3_100, 5_100, 61_000, 9 * MINUTE_MS, 12 * MINUTE_MS, 31 * MINUTE_MS]) })],
  [1, () => ({ do: 'background' })],
  [1, (r) => ({ do: 'takes', notes: r.pick(['now', 'now', 'not now', 'never']) })],
  [1, (r) => ({ do: 'hook', asked: r.bool() })],
  [1, () => ({ do: 'restart' })],
  [3, () => ({ do: 'letGo' })],
  [1, (r) => ({ do: 'model', name: r.pick(['opus', 'opus', 'sonnet']) })],
  [1, () => ({ do: 'renamed' })],
  [1, (r) => ({ do: 'setting', off: r.pick([null, null, 'controlled', 'nudge']) })],
]
const BAG = STEPS.flatMap(([weight, make]) => Array.from({ length: weight }, () => make))
const anyStep = (r: Rng): Step => r.pick(BAG)(r)

const AT_LEAST = {
  message: 100, begin: 1_000, work: 1_000, ask: 500, auto: 100, byHand: 50, compacts: 200, read: 500, end: 1_000, refuse: 20, card: 100, answer: 100, gone: 100, back: 100, swap: 100, reset: 50, blank: 100, time: 1_000, background: 50, takes: 100, hook: 100, restart: 100, letGo: 100, model: 100, renamed: 100, setting: 100,
  'sent after a compaction': 200, 'step arrived': 1_000, 'reminder told': 500, 'reminder waited': 50, 'refusal': 100, 'stopped with a request': 50, 'own compaction': 50, 'marked turn': 200, 'unmarked turn': 1_000, 'second reminder': 50, 'share told before a restart': 20, 'older reading left out': 20, 'estimate shown': 500, 'limit read': 100, 'window forgotten': 20,
} satisfies Record<Step['do'], number> & Record<string, number>
type Seen = keyof typeof AT_LEAST

const freshCycle = () => ({ sizes: new Set<number>(), told: new Set<Reminder>(), waiting: null as Reminder | null, onItsWay: null as Reminder | null, open: false, stored: null as number | null })

class Conversation {
  readonly wrong: string[] = []
  private readonly settings = memorySettings()
  private readonly handles = new Map<string, SessionHandle>()
  private readonly restarting = new Map<string, Promise<void>>()
  private readonly held: (() => void)[] = []
  private readonly queue: Turn[] = []
  private readonly told: string[] = []
  private readonly steps = new Map<string, 'open' | 'replaced' | 'either'>()
  private readonly stopped = new Set<string>()
  private readonly meant: Record<Name, Resolved> = { opus: 'opus-5', sonnet: 'sonnet-5' }
  private readonly windows = new Map<Name, { resolved: string | null; window: number }>()
  private readonly m = { id: 's1', tool: 'claude', kind: 'worker', projectId: null, model: 'opus', state: 'waiting_input', live: true, context: null } as unknown as SessionInfo
  private process: { name: Name; resolved: Resolved; point: boolean } = { name: 'opus', resolved: 'opus-5', point: true }
  private leaving = { now: false }
  private context!: SessionContext

  private size = 20_000
  private least = COMPACT_FLOOR_TOKENS
  private requested = true
  private unread = false
  private lastRequest: number | null = null
  private asked = false
  private flight: { at: number; sure: boolean } | null = null
  private restSince = Date.now()
  private compactedThisRest = false
  private cycle = freshCycle()
  private sighted = false
  private figures = new Set<number>()
  private figureShown = false
  private readThisTurn = false
  private owed: number | null = null
  private estimatedAt = 0

  private turn: Turn | null = null
  private compacted = false
  private card = false
  private background = false
  private alive = true
  private notes: 'now' | 'not now' | 'never' = 'now'
  private asking = false
  private off: 'controlled' | 'nudge' | null = null
  private named = 0

  constructor(private readonly saw: (what: Seen) => void) {
    this.open()
    this.host()
    this.read(false)
  }

  private open(): void {
    const say = (text: string) => this.notes === 'now' && (this.hear(text), true)
    this.handles.set('s1', {
      sessionId: 's1',
      externalId: null,
      send: () => undefined,
      respondApproval: () => false,
      interrupt: () => undefined,
      dispose: async () => undefined,
      queuedInputs: () => this.queue.length,
      ...(this.notes === 'never' ? {} : { nudge: say }),
    })
  }

  private host(): void {
    const leaving = { now: false }
    const own = {
      events: {
        onEvent: (e: NormalizedEvent) => (leaving.now ? undefined : this.emit(e)),
        sendCompact: () => this.compactSent(),
        deliverMail: async (_id: string, input: { text: string }, gate?: { leaving(): boolean; atRest(): boolean }) => {
          await this.restarting.get('s1')
          if (gate?.leaving() || !gate?.atRest()) throw new Error('the session is not at rest')
          for (const step of this.stopped) if (input.text.includes(step)) this.wrong.push(`4: ${step} was sent after the person stopped the turn`)
          this.hear(input.text)
          this.queue.push('then')
        },
      },
      processes: { sessionIdle: () => this.idle() },
      restartPolicy: { applyDeferredRestart: () => undefined, deferredRestarts: this.restarting },
      tenure: { get disposing() { return leaving.now } },
    }
    const answer: HookAnswer = { parts: [], refused: null, missed: [], late: [] }
    const modules = {
      mail: { view: { takesTurn: () => this.alive && !this.card && !inTurn(this.m.state), canReadMail: () => true, hooks: { peek: () => null } } },
      preferences: { store: { uiPreferences: () => ({ autoCompact: this.off ? { ...SETTING, [this.off]: false } : SETTING }) } },
    }
    this.leaving = leaving
    this.context = wire({
      host: { adapters: new Map(), handles: this.handles, meta: new Map([['s1', this.m]]), store: { settings: this.settings }, isLive: () => this.alive, listSessions: () => [this.m] },
      own: () => own,
      modules: () => modules,
      texts: COMPACT_TEXTS,
      hook: () => (this.asking ? new Promise((resolve) => this.held.push(() => resolve(answer))) : null),
    } as unknown as ContextDeps)
    this.context.start()
  }

  private idle(): SessionIdle {
    if (this.card) return { idle: false, reason: 'question' }
    if (inTurn(this.m.state)) return { idle: false, reason: 'turn' }
    return this.background ? { idle: false, reason: 'background' } : { idle: true }
  }

  private emit(raw: NormalizedEvent, state = this.m.state): void {
    const { m } = this
    if (raw.type === 'context_update' && this.context.contextMeter.stale(raw)) {
      this.saw('older reading left out')
      this.context.observe(raw, false)
      return this.figureHolds()
    }
    const e = raw.type === 'context_update' && raw.exactness !== 'estimate' ? this.againstOwnWindow(raw) : raw
    const wasBusy = inTurn(m.state)
    m.state = state
    m.context = nextContext(m.context, e)
    if (!wasBusy && inTurn(state)) this.context.selfCompaction.stepOpens('s1')
    const ended = wasBusy && !inTurn(state)
    if (ended) this.markHolds()
    if (!this.sighted) [this.sighted, this.cycle.stored] = [true, this.off ? null : (m.context?.used ?? null)]
    if ((e.type === 'compaction' && !e.failed) || e.type === 'conversation_reset') this.cycle = freshCycle()
    this.context.observe(e, ended)
    const estimate = this.context.contextMeter.observe(e, m)
    if (estimate) {
      this.saw('estimate shown')
      this.estimatedAt = Date.now()
      this.emit(estimate)
    }
    this.figureHolds()
  }

  private hear(text: string): void {
    this.told.push(text)
    const size = /^\[Centralu\] Notice: Your context is now about \d+% full \((\d+)k of /.exec(text)?.[1]
    if (size === undefined) return
    const { cycle } = this
    this.saw('reminder told')
    if (/compacts it by itself/.test(text)) this.saw('second reminder')
    if (!cycle.sizes.has(Number(size))) this.wrong.push(`3: a reminder told ${size}k, a size from before the last compaction`)
    else if (cycle.waiting === null) this.wrong.push(`7: a reminder of ${size}k was told again, or before its share`)
    if (cycle.onItsWay === null || cycle.onItsWay === cycle.waiting) cycle.waiting = null
    cycle.onItsWay = null
  }

  private compactSent(): void {
    if (!this.alive) throw new Error('no process')
    if (this.least !== COMPACT_FLOOR_TOKENS) this.saw('sent after a compaction')
    if (this.size < this.least) this.wrong.push(`1: /compact at ${this.size}, under ${this.least}`)
    if (inTurn(this.m.state) || this.card) this.wrong.push('4: /compact in a turn or behind a card')
    if (!this.asked) {
      this.saw('own compaction')
      const window = this.windows.get(this.chosen())?.window ?? Infinity
      const rested = Date.now() - this.restSince
      if (rested < IDLE_COMPACT_MINUTES * MINUTE_MS || this.background) this.wrong.push(`5: Centralu compacted by itself after ${rested} ms of rest`)
      if (this.compactedThisRest) this.wrong.push('5: Centralu compacted twice in one rest')
      if (this.off === 'controlled' || (this.m.context?.used ?? 0) < window * SETTING.idleShare) this.wrong.push('5: Centralu compacted under its share, or switched off')
    }
    this.asked = false
    this.flight = { at: Date.now(), sure: true }
    this.queue.push('compact')
  }

  private chosen(): Name {
    return this.m.model === 'sonnet' ? 'sonnet' : 'opus'
  }

  private markHolds(): void {
    if (this.flight && (!this.flight.sure || Date.now() - this.flight.at >= GIVES_UP_MS)) return
    const compacts = this.turn === 'compact' && this.compacted && this.flight !== null
    this.saw(compacts ? 'marked turn' : 'unmarked turn')
    if (this.context.selfCompaction.compactTurn('s1') !== compacts) this.wrong.push(`6: a ${this.turn} turn is ${compacts ? 'not ' : ''}marked as the one that compacts`)
  }

  private figureHolds(): void {
    const used = this.m.context?.used
    if (!inTurn(this.m.state) || used === undefined) return
    if (this.figures.has(used)) this.figureShown = true
    else if (this.figureShown) this.wrong.push(`8: the size shown went back to ${used}, of an older turn`)
  }

  private againstOwnWindow(e: Extract<NormalizedEvent, { type: 'context_update' }>): NormalizedEvent {
    const { modelWindows } = this.context
    const { name } = this.process
    const before = this.windows.get(name)
    const same = before?.resolved === e.model
    const window = modelWindows.shareWindow({ ...this.m, model: name }, e)
    if (e.capped) {
      this.saw('limit read')
      if (before && !same) this.saw('window forgotten')
      if (!same) this.windows.delete(name)
    } else this.windows.set(name, { resolved: e.model ?? null, window: e.window })
    const right = e.capped && before && same ? Math.max(before.window, e.window) : e.window
    if (window !== right) this.wrong.push(`9: the size is shown against ${window}, not ${right}`)
    this.windowsHold()
    const { compactAt, capped: _capped, ...rest } = e
    return { ...rest, window, ...(compactAt !== undefined && compactAt < window ? { compactAt } : {}) }
  }

  private windowsHold(): void {
    for (const name of ['opus', 'sonnet'] as const) {
      const [kept, own] = [this.context.modelWindows.of({ ...this.m, model: name }), this.windows.get(name)?.window ?? null]
      if (kept !== own) this.wrong.push(`9: ${kept} is kept as the window of ${name}, which said ${own}`)
    }
  }

  private read(limit: boolean): void {
    const { resolved, point } = this.process
    const own = OWN_WINDOW[resolved]
    const older = this.turn ? this.owed : null
    this.owed = null
    this.unread = false
    if (this.turn && older === null) {
      this.readThisTurn = true
      this.figures.add(this.size)
    }
    this.emit({ type: 'context_update', sessionId: 's1', used: older ?? this.size, window: limit ? TOOLS_LIMIT : own, exactness: 'exact', model: resolved, ...(limit ? { capped: true } : {}), ...(point ? { compactAt: Math.round(own * SETTING.share) } : {}) })
    if (!this.turn && this.m.context?.used !== this.size) this.wrong.push(`8: ${this.m.context?.used} is shown at rest, the tool read ${this.size}`)
  }

  private shrink(to: number, trigger: 'auto' | 'manual'): void {
    this.size = Math.min(this.size, to)
    this.least = this.size + COMPACT_GROWTH_TOKENS
    this.requested = false
    this.unread = true
    this.lastRequest = null
    this.owed = null
    this.figures.add(this.size)
    this.emit({ type: 'compaction', sessionId: 's1', failed: false, trigger, after: this.size })
  }

  private async work(grow: number, ms: number): Promise<void> {
    await this.pass(ms)
    this.size = Math.min(this.size + grow, MOST)
    if (!this.requested) this.least = this.size + COMPACT_GROWTH_TOKENS
    this.requested = true
    this.lastRequest = this.size
    this.figures.add(this.size)
    const { cycle } = this
    cycle.sizes.add(Math.round(this.size / 1000))
    this.reminderFalls()
    const waits = cycle.waiting !== null && cycle.onItsWay === null
    const later = this.asking || this.restarting.size > 0
    if (waits && later) [cycle.onItsWay] = [cycle.waiting, this.saw('reminder waited')]
    this.request(this.size)
    if (waits && !later && this.notes === 'now' && cycle.waiting !== null) this.wrong.push(`7: the ${cycle.waiting} reminder was not told at ${this.size}`)
    const estimates = !this.readThisTurn && this.m.context !== null && Date.now() - this.estimatedAt >= ESTIMATE_GAP_MS
    if (estimates && this.m.context?.used !== this.size) this.wrong.push(`8: ${this.m.context?.used} is shown in a turn that reached ${this.size}`)
  }

  private reminderFalls(): void {
    const { cycle, size } = this
    const window = this.windows.get(this.chosen())?.window
    if (window === undefined || size < this.least || this.off) return
    const at = this.m.context?.compactAt
    const point = at !== undefined && at < window ? at / window : null
    const shares = nudgeShares({ ...SETTING, share: point ?? SETTING.share })
    const past = (used: number) => (['first', 'second'] as const).filter((k) => shares[k] <= used / window)
    if (!cycle.open && cycle.stored) {
      const before = past(cycle.stored)
      if (before.length > 0) this.saw('share told before a restart')
      for (const k of before) cycle.told.add(k)
    }
    cycle.open = true
    const now = past(size).filter((k) => !cycle.told.has(k) && (k === 'first' || point !== null))
    for (const k of now) cycle.told.add(k)
    cycle.waiting = now.at(-1) ?? cycle.waiting
  }

  private request(inputTokens: number): void {
    this.emit({
      type: 'usage_update',
      sessionId: 's1',
      tokens: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
      request: { inputTokens: Math.floor(inputTokens / 2), cacheReadTokens: Math.ceil(inputTokens / 2) },
    })
  }

  private reset(): void {
    this.size = 5_000
    this.least = COMPACT_FLOOR_TOKENS
    this.requested = true
    this.unread = false
    this.lastRequest = null
    this.owed = null
    this.emit({ type: 'conversation_reset', sessionId: 's1' })
  }

  private ask(then: boolean): void {
    const name = `step-${++this.named}.`
    const size = this.lastRequest ?? (this.unread ? null : (this.m.context?.used ?? 0))
    const o = this.context.compact('s1', undefined, then ? name : undefined)
    if (o.state !== 'joined') {
      const under = size !== null && size < this.least
      if (under) this.saw('refusal')
      const holds = under ? o.state === 'under_floor' && o.used === size && o.floor === this.least : o.state === 'asked' || (o.state === 'refused_again' && size === null)
      if (!holds) this.wrong.push(`4: at ${size}, with ${this.least} to reach, the answer was ${JSON.stringify(o)}`)
    }
    if (o.state !== 'asked' && o.state !== 'joined') return
    if (o.state === 'asked') this.asked = true
    for (const step of this.openSteps()) this.steps.set(step, this.held.length > 0 ? 'either' : 'replaced')
    if (then) this.steps.set(name, 'open')
  }

  private openSteps(): string[] {
    return [...this.steps].filter(([step, is]) => is === 'open' && this.said(step) === 0).map(([step]) => step)
  }

  private end(how: End, read: boolean): void {
    if (how !== 'done') {
      this.card = false
      if (this.asked) this.saw('stopped with a request')
      this.asked = false
      for (const step of this.openSteps()) this.stopped.add(step)
    }
    if (read) this.read(false)
    this.owed = this.readThisTurn ? null : this.size
    this.restSince = Date.now()
    this.compactedThisRest = this.turn === 'compact' && this.compacted && this.flight !== null
    if (how === 'stopped') this.emit({ type: 'state_change', sessionId: 's1', state: 'waiting_input', reason: 'interrupted' }, 'waiting_input')
    else if (how === 'error') this.emit({ type: 'error', sessionId: 's1', error: { code: 'internal', message: 'x', retryable: false } }, 'error')
    else if (how === 'limit') this.emit({ type: 'limit_reached', sessionId: 's1' }, 'limited')
    else this.emit({ type: 'turn_complete', sessionId: 's1' }, 'waiting_input')
    this.landed(how !== 'done')
    this.turn = null
  }

  private landed(stopped: boolean): void {
    if (!this.flight || this.queue.includes('compact')) return
    if (stopped || (this.turn === 'compact' && this.compacted)) this.flight = null
    else if (this.turn === 'compact') this.flight.sure = false
  }

  private begin(): void {
    const next = this.queue.shift()
    if (!next) return
    this.turn = next
    this.compacted = false
    this.compactedThisRest = false
    this.lastRequest = null
    this.readThisTurn = false
    this.figureShown = false
    this.figures = new Set()
    if (next !== 'compact' && this.notes === 'never') for (const text of this.context.selfCompaction.takeHeld('s1')) this.hear(text)
    this.emit({ type: 'state_change', sessionId: 's1', state: 'working' }, 'working')
  }

  private async swap(left: 'nothing' | 'limit' | 'window'): Promise<void> {
    await this.letGo()
    this.leaving.now = true
    this.context.stop()
    if (left !== 'nothing') {
      this.settings.setAppSetting('model_window:claude:opus', JSON.stringify(left === 'limit' ? { window: TOOLS_LIMIT, model: 'opus-5' } : { window: 400_000, model: null }))
      if (left === 'limit') this.windows.delete('opus')
      else this.windows.set('opus', { resolved: null, window: 400_000 })
    }
    Object.assign(this, { least: COMPACT_FLOOR_TOKENS, requested: true, unread: false, lastRequest: null, asked: false, flight: null, restSince: Date.now(), compactedThisRest: false, cycle: freshCycle(), sighted: false, owed: null, estimatedAt: 0 })
    this.host()
    this.windowsHold()
  }

  private gone(): void {
    if (this.turn) this.end('stopped', false)
    this.queue.length = 0
    this.card = false
    this.asked = false
    if (this.flight) this.flight.sure = false
    this.handles.delete('s1')
    this.live(false)
  }

  private back(point: boolean): void {
    this.process = { name: this.chosen(), resolved: this.meant[this.chosen()], point }
    this.open()
    this.live(true)
  }

  private live(live: boolean): void {
    this.alive = live
    this.m.live = live
    this.restSince = Date.now()
    this.emit({ type: 'session_live', sessionId: 's1', live })
  }

  private answer(turn: boolean): void {
    this.card = false
    this.restSince = Date.now()
    if (turn && !this.turn) {
      this.queue.unshift('message')
      return this.begin()
    }
    this.emit({ type: 'approval_resolved', sessionId: 's1', requestId: 'r1', decision: 'allow' })
  }

  private async letGo(): Promise<void> {
    this.restarting.clear()
    for (const go of this.held.splice(0)) go()
    await vi.advanceTimersByTimeAsync(0)
    this.cycle.onItsWay = null
  }

  private async pass(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms)
  }

  private takes(notes: 'now' | 'not now' | 'never'): void {
    this.notes = notes
    if (this.alive) this.open()
  }

  private async restWithBackground(): Promise<void> {
    this.background = true
    await this.pass(MINUTE_MS + 1_000)
    this.background = false
    this.restSince = Date.now()
  }

  private refuse(): void {
    this.queue.shift()
    this.flight = null
    this.emit({ type: 'error', sessionId: 's1', error: { code: 'refused', message: 'x', retryable: false } })
  }

  private compacts(to: number | null): void {
    this.compacted = true
    if (to === null) this.emit({ type: 'compaction', sessionId: 's1', failed: true, trigger: 'manual' })
    else this.shrink(to, 'manual')
  }

  private can(s: Step): boolean {
    const working = this.alive && this.turn !== null && !this.card
    const resting = this.alive && this.turn === null && !this.card
    switch (s.do) {
      case 'work':
      case 'ask':
      case 'auto':
      case 'card':
      case 'blank':
        return working && this.turn !== 'compact'
      case 'byHand':
        return working && this.turn === 'message' && this.flight === null
      case 'compacts':
        return working && this.turn === 'compact' && !this.compacted
      case 'begin':
      case 'background':
        return resting
      case 'refuse':
        return resting && this.queue[0] === 'compact'
      case 'message':
      case 'read':
      case 'gone':
        return this.alive
      case 'reset':
        return this.alive && this.turn === null
      case 'end':
        return this.alive && this.turn !== null
      case 'answer':
        return this.card
      case 'back':
        return !this.alive
      case 'restart':
        return this.restarting.size === 0
      case 'letGo':
        return this.held.length + this.restarting.size > 0
      default:
        return true
    }
  }

  private act(s: Step): Promise<void> | void {
    switch (s.do) {
      case 'message': return void this.queue.push('message')
      case 'begin':
        if (this.queue.length === 0) this.queue.push('message')
        return this.begin()
      case 'work': return this.work(s.grow, s.ms)
      case 'ask': return this.ask(s.then)
      case 'auto': return this.shrink(s.to, 'auto')
      case 'byHand': return this.shrink(5_000, 'manual')
      case 'compacts': return this.compacts(s.to)
      case 'read': return this.read(s.limit)
      case 'end': return this.end(s.how, s.read)
      case 'refuse': return this.refuse()
      case 'card': return void (this.card = true)
      case 'answer': return this.answer(s.turn)
      case 'gone': return this.gone()
      case 'back': return this.back(s.point)
      case 'swap': return this.swap(s.left)
      case 'reset': return this.reset()
      case 'blank': return this.request(0)
      case 'time': return this.pass(s.ms)
      case 'background': return this.restWithBackground()
      case 'takes': return this.takes(s.notes)
      case 'hook': return void (this.asking = s.asked)
      case 'restart': return void this.restarting.set('s1', new Promise((resolve) => this.held.push(resolve)))
      case 'letGo': return this.letGo()
      case 'model': return void (this.m.model = s.name)
      case 'renamed': return void (this.meant.opus = this.meant.opus === 'opus-5' ? 'opus-6' : 'opus-5')
      case 'setting': return void (this.off = s.off)
    }
  }

  async take(s: Step): Promise<void> {
    if (s.do === 'compacts' && this.can({ do: 'begin' }) && this.queue[0] === 'compact') this.begin()
    if (!this.can(s)) return
    this.saw(s.do)
    await this.act(s)
    await vi.advanceTimersByTimeAsync(0)
  }

  async rest(): Promise<void> {
    const last: Step[] = [{ do: 'takes', notes: 'now' }, { do: 'hook', asked: false }, { do: 'letGo' }, { do: 'back', point: true }, { do: 'answer', turn: false }, { do: 'compacts', to: 5_000 }, { do: 'end', how: 'done', read: true }]
    for (const s of last) await this.take(s)
    let turns = 0
    for (const ms of [5_100, 61_000, 31 * MINUTE_MS, 5_100]) {
      await this.take({ do: 'message' })
      while (this.queue.length > 0) {
        if (++turns > LAST_TURNS) throw new Error('the session never comes to rest')
        for (const s of [{ do: 'begin' }, { do: 'compacts', to: 5_000 }, { do: 'work', grow: 0, ms: 0 }, { do: 'end', how: 'done', read: true }] as const) await this.take(s)
      }
      await this.take({ do: 'time', ms })
    }
    for (const [step, is] of this.steps) {
      const said = this.said(step)
      if (said === 1) this.saw('step arrived')
      if (is === 'open' ? said !== 1 : said > (is === 'either' ? 1 : 0)) this.wrong.push(`2: ${step} (${is}) came ${said} times`)
    }
  }

  private said(step: string): number {
    return this.told.filter((t) => t.includes(step)).length + (this.settings.m.get('compact_notes:s1')?.split(step).length ?? 1) - 1
  }
}

describe('the context of a session, in any order of what can happen to it (#3196)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('keeps its nine rules', async () => {
    const seen = new Map<Seen, number>()
    await forAllRuns(
      anyStep,
      LENGTH,
      async (steps) => {
        vi.clearAllTimers()
        const c = new Conversation((what) => void seen.set(what, (seen.get(what) ?? 0) + 1))
        for (const s of steps) await c.take(s)
        await c.rest()
        expect(c.wrong).toEqual([])
      },
      RUNS,
    )
    const rare = (Object.keys(AT_LEAST) as Seen[]).filter((what) => (seen.get(what) ?? 0) < AT_LEAST[what])
    expect(rare.map((what) => `${what}: ${seen.get(what) ?? 0} of ${AT_LEAST[what]}`)).toEqual([])
  })
})
