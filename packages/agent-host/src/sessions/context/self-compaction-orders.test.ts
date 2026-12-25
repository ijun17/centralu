import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COMPACT_GROWTH_TOKENS, DEFAULT_AUTO_COMPACT, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import { inTurn } from '../../idle.js'
import { MINUTE_MS } from '../../kernel/time-constants.js'
import { forAllRuns, type Rng } from '../../property.test-helpers.js'
import { COMPACT_TEXTS } from '../../tools/compact-texts.js'
import { ContextNudges } from './context-nudges.js'
import { COMPACT_FLOOR_TOKENS } from './self-compaction.js'
import { memorySettings, world } from './self-compaction.test-helpers.js'

const WINDOW = 400_000
const SETTING = { ...DEFAULT_AUTO_COMPACT, share: 0.6, idleShare: 0.3, nudgeFirst: 0.3 }
const LENGTH = 80
const LAST_TURNS = 50
const RUNS = 2_000

type End = 'done' | 'stopped' | 'error' | 'limit'
type Step =
  | { do: 'message' | 'begin' | 'read' | 'refuse' | 'card' | 'gone' | 'back' | 'swap' | 'reset' | 'blank' | 'sweep' | 'letGo' }
  | { do: 'work'; grow: number }
  | { do: 'ask'; then: boolean }
  | { do: 'auto'; to: number }
  | { do: 'compacts'; to: number | null }
  | { do: 'end'; how: End; read: boolean }
  | { do: 'answer'; turn: boolean }
  | { do: 'time'; ms: number }
  | { do: 'takes'; quiet: boolean }
  | { do: 'hook'; asked: boolean }

const small = (r: Rng) => r.int(5_000, 140_000)
const STEPS: readonly (readonly [number, (r: Rng) => Step])[] = [
  [2, () => ({ do: 'message' })],
  [14, () => ({ do: 'begin' })],
  [14, (r) => ({ do: 'work', grow: r.int(0, 70_000) })],
  [8, (r) => ({ do: 'ask', then: r.bool(0.8) })],
  [2, (r) => ({ do: 'auto', to: small(r) })],
  [6, (r) => ({ do: 'compacts', to: r.bool(0.85) ? small(r) : null })],
  [3, () => ({ do: 'read' })],
  [8, (r) => ({ do: 'end', how: r.pick(['done', 'done', 'done', 'done', 'done', 'stopped', 'error', 'limit']), read: r.bool() })],
  [1, () => ({ do: 'refuse' })],
  [2, () => ({ do: 'card' })],
  [2, (r) => ({ do: 'answer', turn: r.bool() })],
  [1, () => ({ do: 'gone' })],
  [8, () => ({ do: 'back' })],
  [1, () => ({ do: 'swap' })],
  [1, () => ({ do: 'reset' })],
  [2, () => ({ do: 'blank' })],
  [4, (r) => ({ do: 'time', ms: r.pick([300, 3_100, 5_100, 61_000, 11 * MINUTE_MS, 31 * MINUTE_MS]) })],
  [3, () => ({ do: 'sweep' })],
  [1, (r) => ({ do: 'takes', quiet: r.bool() })],
  [1, (r) => ({ do: 'hook', asked: r.bool() })],
  [2, () => ({ do: 'letGo' })],
]
const BAG = STEPS.flatMap(([weight, make]) => Array.from({ length: weight }, () => make))
const anyStep = (r: Rng): Step => r.pick(BAG)(r)

type Turn = 'message' | 'compact' | 'then'

class Conversation {
  readonly sent: { size: number; least: number }[] = []
  readonly notices: { from: number; read: number; said: string; size: number }[] = []
  private readonly settings = memorySettings()
  private readonly told: string[] = []
  private readonly steps = new Map<string, 'open' | 'replaced'>()
  private readonly held: (() => void)[] = []
  private readonly queue: Turn[] = []
  private w = world({ context: { used: 20_000, window: WINDOW, exactness: 'exact' } }, this.settings)
  private nudges = this.watch()
  private size = 20_000
  private least = COMPACT_FLOOR_TOKENS
  private requested = true
  private compactions = 0
  private turn: Turn | null = null
  private compacted = false
  private card = false
  private alive = true
  private quiet = true
  private asking = false
  private named = 0

  private watch(): ContextNudges {
    const { w } = this
    w.state.setting = SETTING
    return new ContextNudges({
      texts: COMPACT_TEXTS,
      session: () => w.m(),
      window: () => WINDOW,
      setting: () => SETTING,
      hasCompactTool: () => true,
      floor: (id) => w.c.floor(id),
      notice: () => undefined,
      nudge: (_id, said, _percent, stands) => {
        const [from, size] = [this.compactions, this.size]
        const give = () => {
          if (!w.state.nudgeTaken) return false
          this.notices.push({ from, read: this.compactions, said, size })
          return true
        }
        return this.asking ? new Promise((resolve) => this.held.push(() => resolve(stands() && give()))) : give()
      },
    })
  }

  private emit(e: NormalizedEvent, ended = false): void {
    this.settle()
    this.w.emit(e, ended)
    this.nudges.observe(e)
    this.settle()
  }

  private settle(): void {
    const { state } = this.w
    const busy = inTurn(this.w.m().state)
    state.running = this.alive
    state.nudgeTaken = this.alive && this.quiet
    state.ready = this.alive && !this.card
    state.idle = this.card ? { idle: false, reason: 'question' } : busy ? { idle: false, reason: 'turn' } : { idle: true }
    for (const _ of this.w.sent.splice(0)) {
      this.sent.push({ size: this.size, least: this.least })
      this.queue.push('compact')
    }
    for (const [, text] of this.w.thens.splice(0)) {
      this.told.push(text)
      this.queue.push('then')
    }
    this.told.push(...this.w.nudges.splice(0))
    state.queued = this.queue.length > 0
  }

  private state(state: SessionInfo['state'], reason?: 'interrupted'): void {
    this.w.m().state = state
    this.emit({ type: 'state_change', sessionId: 's1', state, ...(reason ? { reason } : {}) }, !inTurn(state))
  }

  private read(): void {
    this.w.m().context = { used: this.size, window: WINDOW, exactness: 'exact' }
    this.emit({ type: 'context_update', sessionId: 's1', used: this.size, window: WINDOW, exactness: 'exact' })
  }

  private shrink(to: number, trigger: 'auto' | 'manual'): void {
    this.size = Math.min(this.size, to)
    this.least = this.size + COMPACT_GROWTH_TOKENS
    this.requested = false
    this.compactions++
    this.w.m().context = { used: this.size, window: WINDOW, exactness: 'estimate' }
    this.emit({ type: 'compaction', sessionId: 's1', failed: false, trigger, after: this.size })
  }

  private work(grow: number): void {
    this.size = Math.min(this.size + grow, WINDOW - 10_000)
    if (!this.requested) this.least = this.size + COMPACT_GROWTH_TOKENS
    this.requested = true
    this.request(this.size)
  }

  private request(inputTokens: number): void {
    this.emit({
      type: 'usage_update',
      sessionId: 's1',
      tokens: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
      request: { inputTokens, cacheReadTokens: 0 },
    })
  }

  private reset(): void {
    this.size = 5_000
    this.least = COMPACT_FLOOR_TOKENS
    this.requested = true
    this.compactions++
    this.w.m().context = null
    this.emit({ type: 'conversation_reset', sessionId: 's1' })
  }

  private ask(then: boolean): void {
    const name = `step-${++this.named}.`
    const o = this.w.c.request('s1', undefined, then ? name : undefined)
    if (o.state !== 'asked' && o.state !== 'joined') return
    for (const [step, is] of this.steps) if (is === 'open' && this.said(step) === 0) this.steps.set(step, 'replaced')
    if (then) this.steps.set(name, 'open')
  }

  private end(how: End, read: boolean): void {
    this.turn = null
    if (how !== 'done') this.card = false
    if (read) this.read()
    if (how === 'stopped') return this.state('waiting_input', 'interrupted')
    this.w.m().state = how === 'error' ? 'error' : how === 'limit' ? 'limited' : 'waiting_input'
    if (how === 'error') this.emit({ type: 'error', sessionId: 's1', error: { code: 'internal', message: 'x', retryable: false } }, true)
    else if (how === 'limit') this.emit({ type: 'limit_reached', sessionId: 's1' }, true)
    else this.emit({ type: 'turn_complete', sessionId: 's1' }, true)
  }

  private begin(): void {
    const next = this.queue.shift()
    if (!next) return
    this.turn = next
    this.compacted = false
    if (next === 'then') this.w.c.stepOpens('s1')
    if (next !== 'compact' && !this.quiet) this.told.push(...this.w.c.takeHeld('s1'))
    this.state('working')
  }

  private swap(): void {
    const { m, state } = this.w
    this.w.c.stop()
    this.nudges.stop()
    this.w = world({ ...m() }, this.settings)
    this.w.state.now = state.now
    this.nudges = this.watch()
    this.least = COMPACT_FLOOR_TOKENS
    this.requested = true
    this.settle()
    this.w.c.recover()
  }

  private gone(): void {
    if (this.turn) this.end('stopped', false)
    this.queue.length = 0
    this.alive = false
    this.card = false
    this.live(false)
  }

  private live(live: boolean): void {
    this.alive = live
    this.w.m().live = live
    this.emit({ type: 'session_live', sessionId: 's1', live })
  }

  private answer(turn: boolean): void {
    this.card = false
    if (turn && !this.turn) {
      this.queue.unshift('message')
      return this.begin()
    }
    this.emit({ type: 'approval_resolved', sessionId: 's1', requestId: 'r1', decision: 'allow' })
  }

  private letGo(): void {
    for (const go of this.held.splice(0)) go()
  }

  private async pass(ms: number): Promise<void> {
    this.w.state.now += ms
    await vi.advanceTimersByTimeAsync(ms)
  }

  async take(s: Step): Promise<void> {
    if (s.do === 'compacts' && this.alive && !this.turn && !this.card && this.queue[0] === 'compact') this.begin()
    const working = this.alive && this.turn !== null && !this.card
    const compacting = working && this.turn === 'compact' && !this.compacted
    const talking = working && this.turn !== 'compact'
    if (s.do === 'message' && this.alive) this.queue.push('message')
    if (s.do === 'begin' && this.alive && !this.turn && !this.card) {
      if (this.queue.length === 0) this.queue.push('message')
      this.begin()
    }
    if (s.do === 'work' && talking) this.work(s.grow)
    if (s.do === 'ask' && talking) this.ask(s.then)
    if (s.do === 'auto' && talking) this.shrink(s.to, 'auto')
    if (s.do === 'compacts' && compacting) {
      this.compacted = true
      if (s.to === null) this.emit({ type: 'compaction', sessionId: 's1', failed: true, trigger: 'manual' })
      else this.shrink(s.to, 'manual')
    }
    if (s.do === 'read' && this.alive) this.read()
    if (s.do === 'end' && this.alive && this.turn) this.end(s.how, s.read)
    if (s.do === 'refuse' && this.alive && !this.turn && this.queue[0] === 'compact') {
      this.queue.shift()
      this.emit({ type: 'error', sessionId: 's1', error: { code: 'refused', message: 'x', retryable: false } })
    }
    if (s.do === 'card' && talking) this.card = true
    if (s.do === 'answer' && this.card) this.answer(s.turn)
    if (s.do === 'gone' && this.alive) this.gone()
    if (s.do === 'back' && !this.alive) this.live(true)
    if (s.do === 'swap') this.swap()
    if (s.do === 'reset' && this.alive && !this.turn) this.reset()
    if (s.do === 'blank' && talking) this.request(0)
    if (s.do === 'time') await this.pass(s.ms)
    if (s.do === 'sweep') this.w.c.sweep()
    if (s.do === 'takes') this.quiet = s.quiet
    if (s.do === 'hook') this.asking = s.asked
    if (s.do === 'letGo') this.letGo()
    await vi.advanceTimersByTimeAsync(0)
    this.settle()
  }

  async rest(): Promise<void> {
    await this.take({ do: 'takes', quiet: true })
    await this.take({ do: 'letGo' })
    await this.take({ do: 'back' })
    await this.take({ do: 'answer', turn: false })
    await this.take({ do: 'compacts', to: 5_000 })
    await this.take({ do: 'end', how: 'done', read: true })
    let turns = 0
    for (const ms of [5_100, 61_000, 31 * MINUTE_MS, 5_100]) {
      await this.take({ do: 'message' })
      while (this.queue.length > 0) {
        if (++turns > LAST_TURNS) throw new Error('the session never comes to rest')
        await this.take({ do: 'begin' })
        await this.take({ do: 'compacts', to: 5_000 })
        await this.take({ do: 'work', grow: 0 })
        await this.take({ do: 'end', how: 'done', read: true })
      }
      await this.take({ do: 'time', ms })
      await this.take({ do: 'sweep' })
    }
  }

  private said(step: string): number {
    return this.told.filter((t) => t.includes(step)).length + (this.settings.m.get('compact_notes:s1')?.split(step).length ?? 1) - 1
  }

  outcomes(): { step: string; is: 'open' | 'replaced'; said: number }[] {
    return [...this.steps].map(([step, is]) => ({ step, is, said: this.said(step) }))
  }
}

describe('a compaction in any order of what can happen to a session (#3190)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const always = (holds: (c: Conversation) => void) =>
    forAllRuns(
      anyStep,
      LENGTH,
      async (steps) => {
        vi.clearAllTimers()
        const c = new Conversation()
        for (const s of steps) await c.take(s)
        await c.rest()
        holds(c)
      },
      RUNS,
    )

  it('no /compact is sent unless the conversation has grown by enough since its last compaction', async () => {
    let sentAgain = 0
    await always((c) => {
      sentAgain += c.sent.filter((s) => s.least !== COMPACT_FLOOR_TOKENS).length
      expect(c.sent.filter((s) => s.size < s.least)).toEqual([])
    })
    expect(sentAgain).toBeGreaterThan(RUNS / 10)
  })

  it('every next step arrives exactly once, or is said to be lost, never neither and never both', async () => {
    let arrived = 0
    await always((c) => {
      const steps = c.outcomes()
      arrived += steps.filter((s) => s.said === 1).length
      expect(steps.filter((s) => s.said !== (s.is === 'open' ? 1 : 0))).toEqual([])
    })
    expect(arrived).toBeGreaterThan(RUNS / 2)
  })

  it('no notice tells a size from before the last compaction', async () => {
    let told = 0
    await always((c) => {
      told += c.notices.length
      expect(c.notices.filter((n) => n.from !== n.read || !n.said.includes(`(${Math.round(n.size / 1000)}k of `))).toEqual([])
    })
    expect(told).toBeGreaterThan(RUNS / 4)
  })
})
