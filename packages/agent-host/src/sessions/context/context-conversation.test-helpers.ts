import { COMPACT_GROWTH_TOKENS, DEFAULT_AUTO_COMPACT, nextContext, nudgeShares, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import type { SessionHandle } from '../../adapters/contract.js'
import { inTurn, type SessionIdle } from '../../idle.js'
import { MINUTE_MS } from '../../kernel/time-constants.js'
import type { HookAnswer } from '../hooks.js'
import { ESTIMATE_GAP_MS } from './context-meter.js'
import { wire, type ContextDeps, type SessionContext } from './index.js'
import { COMPACT_FLOOR_TOKENS, IDLE_COMPACT_MINUTES } from './self-compaction.js'
import { COMPACT_TEXTS, memorySettings, passFakeTime } from './self-compaction.test-helpers.js'
import { settingThenKeep } from './then-keep.js'

const OWN_WINDOW = { 'opus-5': 400_000, 'opus-6': 500_000, 'sonnet-5': 350_000 } as const
const TOOLS_LIMIT = 295_000
const MOST = 290_000
const SETTING = { ...DEFAULT_AUTO_COMPACT, share: 0.6, idleShare: 0.3, nudgeFirst: 0.3 }
const LAST_TURNS = 50
const NOTES_KEPT = 3
const GIVES_UP_MS = 30 * MINUTE_MS

type Resolved = keyof typeof OWN_WINDOW
export type Name = 'opus' | 'sonnet'
export type End = 'done' | 'stopped' | 'error' | 'limit'
type Reminder = 'first' | 'second'
type Turn = 'message' | 'compact' | 'then'
export type Step =
  | { do: 'message' | 'begin' | 'gone' | 'deleted' | 'woke' | 'reset' | 'blank' | 'letGo' | 'background' | 'restart' | 'renamed' }
  | { do: 'work'; grow: number | 'just enough'; ms: number }
  | { do: 'card'; asks: 'approval' | 'question' }
  | { do: 'ask'; then: boolean | 'in the same words' }
  | { do: 'refuse'; what: 'compact' | 'compact after a turn' | 'message' }
  | { do: 'shrinks'; to: number; by: 'the tool' | 'the person' }
  | { do: 'compacts'; to: number | null }
  | { do: 'read'; limit: boolean }
  | { do: 'end'; how: End; read: boolean }
  | { do: 'answer'; by: 'an event' | 'a turn' | 'nothing' }
  | { do: 'back'; point: boolean }
  | { do: 'model'; name: Name }
  | { do: 'swap'; left: 'nothing' | 'limit' | 'window' }
  | { do: 'time'; ms: number }
  | { do: 'takes'; notes: 'now' | 'not now' | 'never' }
  | { do: 'hook'; asked: boolean }
  | { do: 'setting'; off: 'controlled' | 'nudge' | null }

export type Seen =
  | Step['do']
  | 'sent after a compaction'
  | 'step arrived'
  | 'reminder told'
  | 'reminder waited'
  | 'refusal'
  | 'refused after another turn'
  | 'stopped with a request'
  | 'own compaction'
  | 'marked turn'
  | 'unmarked turn'
  | 'second reminder'
  | 'share told before a restart'
  | 'older reading left out'
  | 'estimate shown'
  | 'limit read'
  | 'window forgotten'
export type Rule = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9

const requestOf = (size: number): NormalizedEvent => ({
  type: 'usage_update',
  sessionId: 's1',
  tokens: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
  request: { inputTokens: Math.floor(size / 2), cacheReadTokens: Math.ceil(size / 2) },
})
const freshCycle = () => ({ sizes: new Set<number>(), told: new Set<Reminder>(), waiting: null as Reminder | null, onItsWay: null as Reminder | null, open: false, stored: null as number | null })

export class Conversation {
  private readonly settings = memorySettings()
  private readonly handles = new Map<string, SessionHandle>()
  private readonly restarting = new Map<string, Promise<void>>()
  private readonly held: (() => void)[] = []
  private readonly queue: Turn[] = []
  private readonly told: string[] = []
  private readonly steps = new Map<string, 'open' | 'replaced' | 'either' | 'asked twice'>()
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
  private askedInTurn = false
  private waitsForCard = false
  private takenForTheRefusedOne = false
  private wronglyRefused: 'and waits' | 'and compacted' | null = null
  private flight: { at: number; sure: boolean; ranAhead: boolean } | null = null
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
  private card: 'approval' | 'question' | null = null
  private background = false
  private alive = true
  private notes: 'now' | 'not now' | 'never' = 'now'
  private asking = false
  private off: 'controlled' | 'nudge' | null = null
  private named = 0

  constructor(
    private readonly saw: (what: Seen) => void,
    private readonly broke: (rule: Rule, what: string) => void,
  ) {
    this.open()
    this.host()
    this.read(false)
  }

  private open(): void {
    const say = (text: string) => {
      if (this.restarting.size > 0) this.broke(4, 'a note went to a process that is about to restart')
      return this.notes === 'now' && (this.hear(text), true)
    }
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
        sendCompact: () => (leaving.now ? this.broke(4, 'a host that had left sent /compact') : this.compactSent()),
        deliverMail: async (_id: string, input: { text: string }, gate?: { leaving(): boolean; atRest(): boolean }) => {
          await this.restarting.get('s1')
          if (gate?.leaving() || !gate?.atRest()) throw new Error('the session is not at rest')
          for (const step of this.stopped) if (input.text.includes(step)) this.broke(4, `${step} was sent after the person stopped the turn`)
          if (this.wronglyRefused === 'and compacted' && /did not compact|ran before the compaction/.test(input.text)) this.broke(2, 'a step said nothing was compacted, or a message ran first, after a compaction with neither')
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
    if (this.card) return { idle: false, reason: this.card }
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
    const ended = wasBusy && !inTurn(state)
    if (ended) this.markHolds()
    this.firstSight()
    if ((e.type === 'compaction' && !e.failed) || e.type === 'conversation_reset') this.cycle = freshCycle()
    this.context.observe(e, ended)
    const onlyFromToolsThatReadEachRequest = e.type === 'usage_update' && e.request?.inputTokens === 0
    const estimate = this.context.contextMeter.observe(e, m, onlyFromToolsThatReadEachRequest)
    if (estimate) {
      this.saw('estimate shown')
      this.estimatedAt = Date.now()
      this.emit(estimate)
    }
    this.figureHolds()
  }

  private firstSight(): void {
    if (!this.sighted) [this.sighted, this.cycle.stored] = [true, this.off ? null : (this.m.context?.used ?? null)]
  }

  private hear(text: string): void {
    this.told.push(text)
    const size = /^\[Centralu\] Notice: Your context is now about \d+% full \((\d+)k of /.exec(text)?.[1]
    if (size === undefined) return
    const { cycle } = this
    this.saw('reminder told')
    if (/compacts it by itself/.test(text)) this.saw('second reminder')
    if (!cycle.sizes.has(Number(size))) this.broke(3, `a reminder told ${size}k, a size from before the last compaction`)
    else if (cycle.waiting === null) this.broke(7, `a reminder of ${size}k was told again, or before its share`)
    if (cycle.onItsWay === null || cycle.onItsWay === cycle.waiting) cycle.waiting = null
    cycle.onItsWay = null
  }

  private compactSent(): void {
    if (!this.alive) {
      if (this.waitsForCard) this.broke(4, '/compact was tried for a session that left with its card')
      this.asked = false
      throw new Error('no process')
    }
    if (this.least !== COMPACT_FLOOR_TOKENS) this.saw('sent after a compaction')
    if (this.size < this.least) this.broke(1, `/compact at ${this.size}, under ${this.least}`)
    if (inTurn(this.m.state) || this.card) this.broke(4, '/compact in a turn or behind a card')
    if (!this.asked) {
      this.saw('own compaction')
      const window = this.windows.get(this.chosen())?.window ?? Infinity
      const rested = Date.now() - this.restSince
      if (rested < IDLE_COMPACT_MINUTES * MINUTE_MS || this.background) this.broke(5, `Centralu compacted by itself after ${rested} ms of rest`)
      if (this.unread) this.broke(5, 'Centralu compacted again before the tool read its size')
      if (this.compactedThisRest) this.broke(5, 'Centralu compacted twice in one rest')
      if (this.off === 'controlled' || (this.m.context?.used ?? 0) < window * SETTING.idleShare) this.broke(5, 'Centralu compacted under its share, or switched off')
    }
    this.asked = false
    this.flight = { at: Date.now(), sure: true, ranAhead: false }
    this.wronglyRefused = null
    this.queue.push('compact')
  }

  private chosen(): Name {
    return this.m.model === 'sonnet' ? 'sonnet' : 'opus'
  }

  private markHolds(): void {
    if (this.takenForTheRefusedOne) return
    if (this.flight && (!this.flight.sure || Date.now() - this.flight.at >= GIVES_UP_MS)) return
    const compacts = this.turn === 'compact' && this.compacted && this.flight !== null
    this.saw(compacts ? 'marked turn' : 'unmarked turn')
    if (this.context.selfCompaction.compactTurn('s1') !== compacts) this.broke(6, `a ${this.turn} turn is ${compacts ? 'not ' : ''}marked as the one that compacts`)
  }

  private figureHolds(): void {
    const used = this.m.context?.used
    if (!inTurn(this.m.state) || used === undefined) return
    if (this.figures.has(used)) this.figureShown = true
    else if (this.figureShown) this.broke(8, `the size shown went back to ${used}, of an older turn`)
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
    if (window !== right) this.broke(9, `the size is shown against ${window}, not ${right}`)
    this.windowsHold()
    const { compactAt, capped: _capped, ...rest } = e
    return { ...rest, window, ...(compactAt !== undefined && compactAt < window ? { compactAt } : {}) }
  }

  private windowsHold(): void {
    for (const name of ['opus', 'sonnet'] as const) {
      const [kept, own] = [this.context.modelWindows.of({ ...this.m, model: name }), this.windows.get(name)?.window ?? null]
      if (kept !== own) this.broke(9, `${kept} is kept as the window of ${name}, which said ${own}`)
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
    if (!this.turn && this.m.context?.used !== this.size) this.broke(8, `${this.m.context?.used} is shown at rest, the tool read ${this.size}`)
  }

  private shrink(to: number, trigger: 'auto' | 'manual'): void {
    if (trigger === 'manual' && this.turn === 'message') {
      const kept = settingThenKeep(this.settings).read('s1')
      this.takenForTheRefusedOne = kept?.stage === 'refused' && /^the tool (refused|never)/.test(kept.why ?? '')
    }
    this.size = Math.min(this.size, to)
    this.least = this.size + COMPACT_GROWTH_TOKENS
    this.requested = false
    this.unread = true
    this.lastRequest = null
    this.owed = null
    this.figures.add(this.size)
    this.emit({ type: 'compaction', sessionId: 's1', failed: false, trigger, after: this.size })
  }

  private async work(grow: number | 'just enough', ms: number): Promise<void> {
    await this.pass(ms)
    this.size = Math.min(grow === 'just enough' ? Math.max(this.size, this.least) : this.size + grow, MOST)
    if (!this.requested) this.least = this.size + COMPACT_GROWTH_TOKENS
    this.requested = true
    this.lastRequest = this.size
    this.figures.add(this.size)
    const { cycle } = this
    cycle.sizes.add(Math.round(this.size / 1000))
    const waits = this.reminderFalls() && cycle.waiting !== null && cycle.onItsWay === null
    const later = this.asking || this.restarting.size > 0
    if (waits && later) [cycle.onItsWay] = [cycle.waiting, this.saw('reminder waited')]
    this.request(this.size)
    if (waits && !later && this.notes === 'now' && cycle.waiting !== null) this.broke(7, `the ${cycle.waiting} reminder was not told at ${this.size}`)
    const estimates = !this.readThisTurn && this.m.context !== null && Date.now() - this.estimatedAt >= ESTIMATE_GAP_MS
    if (estimates && this.m.context?.used !== this.size) this.broke(8, `${this.m.context?.used} is shown in a turn that reached ${this.size}`)
  }

  private reminderFalls(): boolean {
    this.firstSight()
    const { cycle, size } = this
    const window = this.windows.get(this.chosen())?.window
    if (window === undefined || size < this.least || this.off) return false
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
    return true
  }

  private request(inputTokens: number): void {
    this.emit(requestOf(inputTokens))
  }

  private reset(): void {
    this.size = 5_000
    this.waitsForCard = false
    this.least = COMPACT_FLOOR_TOKENS
    this.requested = true
    this.unread = false
    this.lastRequest = null
    this.owed = null
    this.emit({ type: 'conversation_reset', sessionId: 's1' })
  }

  private ask(then: boolean | 'in the same words'): void {
    const again = then === 'in the same words'
    const name = `step-${again ? this.named : ++this.named}.`
    const size = this.lastRequest ?? (this.unread ? null : (this.m.context?.used ?? 0))
    const o = this.context.compact('s1', undefined, then ? name : undefined)
    if (o.state !== 'joined') {
      const under = size !== null && size < this.least
      if (under) this.saw('refusal')
      const holds = under ? o.state === 'under_floor' && o.used === size && o.floor === this.least : o.state === 'asked' || (o.state === 'refused_again' && size === null)
      if (!holds) this.broke(4, `at ${size}, with ${this.least} to reach, the answer was ${JSON.stringify(o)}`)
    }
    if (o.state !== 'asked' && o.state !== 'joined') return
    if (o.state === 'asked') this.asked = this.askedInTurn = true
    this.dropSteps()
    if (then) this.steps.set(name, again ? 'asked twice' : 'open')
  }

  private dropSteps(): void {
    for (const step of this.openSteps()) this.steps.set(step, this.held.length > 0 ? 'either' : 'replaced')
  }

  private openSteps(): string[] {
    return [...this.steps].filter(([step, is]) => is === 'open' && this.said(step) === 0).map(([step]) => step)
  }

  private end(how: End, read: boolean): void {
    if (how !== 'done') {
      this.card = null
      if (this.asked) this.saw('stopped with a request')
      this.asked = false
      for (const step of this.steps.keys()) if (this.said(step) === 0) this.stopped.add(step)
    }
    if (read) this.read(false)
    const goes = this.asked && this.askedInTurn && this.lastRequest !== null && this.lastRequest >= this.least
    this.waitsForCard = goes && this.card !== null
    this.owed = this.readThisTurn || !this.sighted ? null : this.size
    this.restSince = Date.now()
    this.compactedThisRest = this.turn === 'compact' && this.compacted && this.flight !== null
    if (how === 'stopped') this.emit({ type: 'state_change', sessionId: 's1', state: 'waiting_input', reason: 'interrupted' }, 'waiting_input')
    else if (how === 'error') this.emit({ type: 'error', sessionId: 's1', error: { code: 'internal', message: 'x', retryable: false } }, 'error')
    else if (how === 'limit') this.emit({ type: 'limit_reached', sessionId: 's1' }, 'limited')
    else this.emit({ type: 'turn_complete', sessionId: 's1' }, 'waiting_input')
    if (goes && this.asked && !this.waitsForCard) this.broke(1, `/compact was asked for and not sent at ${this.lastRequest}`)
    this.landed(how !== 'done')
    this.turn = null
  }

  private landed(stopped: boolean): void {
    if (!this.flight) return
    if (stopped || (this.turn === 'compact' && this.compacted)) this.flight = null
    else if (this.turn === 'compact' && !this.queue.includes('compact')) this.flight.sure = false
  }

  private begin(): void {
    const next = this.queue.shift()
    if (!next) return
    this.turn = next
    if (this.flight) this.flight.ranAhead = true
    if (this.waitsForCard) this.asked = false
    this.compacted = this.compactedThisRest = this.askedInTurn = this.waitsForCard = this.takenForTheRefusedOne = false
    this.lastRequest = null
    this.readThisTurn = false
    this.figureShown = false
    this.figures = new Set()
    if (next !== 'compact' && this.notes === 'never') for (const text of this.context.selfCompaction.takeHeld('s1')) this.hear(text)
    this.emit({ type: 'state_change', sessionId: 's1', state: 'working' }, 'working')
  }

  private async swap(left: 'nothing' | 'limit' | 'window'): Promise<void> {
    this.leaving.now = true
    this.context.stop()
    await this.letGo()
    const told = this.told.length
    this.context.observe(requestOf(MOST), false)
    this.context.observe({ type: 'turn_complete', sessionId: 's1' }, true)
    if (this.told.length > told) this.broke(4, 'a host that had left told a reminder')
    if (left !== 'nothing') {
      this.settings.setAppSetting('model_window:claude:opus', JSON.stringify(left === 'limit' ? { window: TOOLS_LIMIT, model: 'opus-5' } : { window: 400_000, model: null }))
      if (left === 'limit') this.windows.delete('opus')
      else this.windows.set('opus', { resolved: null, window: 400_000 })
    }
    this.knowsNothing()
    this.host()
    this.windowsHold()
  }

  private knowsNothing(): void {
    Object.assign(this, { least: COMPACT_FLOOR_TOKENS, requested: true, unread: false, lastRequest: null, asked: false, waitsForCard: false, flight: null, restSince: Date.now(), compactedThisRest: false, cycle: freshCycle(), sighted: false, owed: null, estimatedAt: 0 })
  }

  private deleted(): void {
    this.gone()
    this.emit({ type: 'session_deleted', sessionId: 's1' })
    this.knowsNothing()
    this.m.context = null
    this.size = 20_000
    this.dropSteps()
  }

  private gone(): void {
    if (this.turn) this.end('stopped', false)
    this.queue.length = 0
    this.card = null
    if (this.flight) this.flight.sure = false
    this.handles.delete('s1')
    this.live(false)
    if (this.waitsForCard) this.asked = this.waitsForCard = false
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

  private async answer(by: 'an event' | 'a turn' | 'nothing'): Promise<void> {
    this.card = null
    this.restSince = Date.now()
    if (by === 'a turn' && !this.turn) {
      this.queue.unshift('message')
      return this.begin()
    }
    if (by === 'nothing' && !this.turn) await this.restWithBackground()
    else this.emit({ type: 'approval_resolved', sessionId: 's1', requestId: 'r1', decision: 'allow' })
    if (this.waitsForCard && this.asked) this.broke(1, '/compact was not sent when the card was gone')
    this.waitsForCard = false
  }

  private async letGo(): Promise<void> {
    this.restarting.clear()
    for (const go of this.held.splice(0)) go()
    await passFakeTime(0)
    this.cycle.onItsWay = null
  }

  private async pass(ms: number): Promise<void> {
    await passFakeTime(ms)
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

  private refuse(what: 'compact' | 'compact after a turn' | 'message'): void {
    if (what === 'compact after a turn') {
      this.queue.unshift('message')
      this.begin()
      this.end('done', false)
      return this.refuse('compact')
    }
    this.queue.splice(this.queue.indexOf(what), 1)
    if (what === 'message') this.wronglyRefused = 'and waits'
    else {
      if (this.flight?.ranAhead) this.saw('refused after another turn')
      const oneMoreWaits = this.queue.includes('compact')
      if (!oneMoreWaits) this.flight = null
      else if (this.flight) this.flight.sure = false
    }
    this.emit({ type: 'error', sessionId: 's1', error: { code: 'refused', message: 'x', retryable: false } })
    if (settingThenKeep(this.settings).read('s1')?.stage === 'sent') this.broke(2, 'a next step still waits for a /compact the tool refused')
  }

  private compacts(to: number | null): void {
    this.compacted = true
    if (this.wronglyRefused && to !== null) this.wronglyRefused = 'and compacted'
    if (to === null) this.emit({ type: 'compaction', sessionId: 's1', failed: true, trigger: 'manual' })
    else this.shrink(to, 'manual')
  }

  private can(s: Step): boolean {
    const working = this.alive && this.turn !== null && !this.card
    const resting = this.alive && this.turn === null && !this.card
    switch (s.do) {
      case 'work':
      case 'ask':
      case 'card':
      case 'blank':
        return working && this.turn !== 'compact'
      case 'shrinks':
        return working && this.turn !== 'compact' && (s.by === 'the tool' || (this.turn === 'message' && this.flight === null))
      case 'compacts':
        return working && this.turn === 'compact' && !this.compacted
      case 'begin':
      case 'woke':
      case 'background':
        return resting
      case 'refuse':
        return resting && (s.what === 'message' ? this.queue.includes('compact') && this.queue.includes('message') : this.queue[0] === 'compact')
      case 'message':
      case 'read':
      case 'gone':
      case 'deleted':
        return this.alive
      case 'reset':
        return this.alive && this.turn === null
      case 'end':
        return this.alive && this.turn !== null
      case 'answer':
        return this.card !== null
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
      case 'shrinks': return this.shrink(s.to, s.by === 'the tool' ? 'auto' : 'manual')
      case 'compacts': return this.compacts(s.to)
      case 'read': return this.read(s.limit)
      case 'end': return this.end(s.how, s.read)
      case 'refuse': return this.refuse(s.what)
      case 'card': return void (this.card = s.asks)
      case 'answer': return this.answer(s.by)
      case 'gone': return this.gone()
      case 'deleted': return this.deleted()
      case 'woke': return this.live(true)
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
    await passFakeTime(0)
    this.nextNotePushesOneOut()
  }

  private nextNotePushesOneOut(): void {
    if (!this.settings.m.has('compact_notes:s1')) return
    const kept = settingThenKeep(this.settings).notes('s1')
    if (kept.length === NOTES_KEPT) for (const [step, is] of this.steps) if (is === 'open' && kept.some((note) => note.includes(step))) this.steps.set(step, 'either')
  }

  async rest(): Promise<void> {
    const last: Step[] = [{ do: 'takes', notes: 'now' }, { do: 'hook', asked: false }, { do: 'letGo' }, { do: 'back', point: true }, { do: 'answer', by: 'an event' }, { do: 'compacts', to: 5_000 }, { do: 'end', how: 'done', read: true }]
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
      if (is === 'open' ? said !== 1 : is === 'asked twice' ? said !== 2 : said > (is === 'either' ? 1 : 0)) this.broke(2, `${step} (${is}) came ${said} times`)
    }
  }

  private said(step: string): number {
    return [...this.told, ...settingThenKeep(this.settings).notes('s1')].filter((t) => t.includes(step)).length
  }
}
