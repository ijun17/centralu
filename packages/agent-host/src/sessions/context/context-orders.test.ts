import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MINUTE_MS } from '../../kernel/time-constants.js'
import { forAllRuns, type Rng } from '../../property.test-helpers.js'
import { Conversation, type Rule, type Seen, type Step } from './context-conversation.test-helpers.js'

const LENGTH = 80
const RUNS = 2_000

const RULES: Record<Rule, string> = {
  1: 'compacts only once the context has grown enough',
  2: 'a next step arrives once, or the agent is told it is lost',
  3: 'a reminder never names a size from before the last compaction',
  4: 'an answer names the true size, and nothing goes out after a stop',
  5: 'Centralu compacts by itself only after ten unbroken minutes at rest',
  6: 'only the turn that compacts is marked as one',
  7: 'each reminder is told once per compaction, at its share and never under the floor',
  8: 'the size shown never goes back to an older turn',
  9: "a window that is remembered is the model's own",
}

const small = (r: Rng) => r.int(5_000, 140_000)
const STEPS: readonly (readonly [number, (r: Rng) => Step])[] = [
  [2, () => ({ do: 'message' })],
  [14, () => ({ do: 'begin' })],
  [16, (r) => ({ do: 'work', grow: r.int(0, 70_000), ms: r.pick([0, 1_000, 4_000]) })],
  [8, (r) => ({ do: 'ask', then: r.bool(0.8) })],
  [3, (r) => ({ do: 'shrinks', to: small(r), by: r.pick(['the tool', 'the tool', 'the person']) })],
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
  message: 100, begin: 1_000, work: 1_000, ask: 500, shrinks: 150, compacts: 200, read: 500, end: 1_000, refuse: 20, card: 100, answer: 100, gone: 100, back: 100, swap: 100, reset: 50, blank: 100, time: 1_000, background: 50, takes: 100, hook: 100, restart: 100, letGo: 100, model: 100, renamed: 100, setting: 100,
  'sent after a compaction': 200, 'step arrived': 1_000, 'reminder told': 500, 'reminder waited': 50, refusal: 100, 'stopped with a request': 50, 'own compaction': 50, 'marked turn': 200, 'unmarked turn': 1_000, 'second reminder': 50, 'share told before a restart': 20, 'older reading left out': 20, 'estimate shown': 500, 'limit read': 100, 'window forgotten': 20,
} satisfies Record<Seen, number>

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
    const saw = (what: Seen) => void seen.set(what, (seen.get(what) ?? 0) + 1)
    await forAllRuns(
      anyStep,
      LENGTH,
      async (steps) => {
        vi.clearAllTimers()
        const broken: string[] = []
        let now = 'before the first step'
        const c = new Conversation(saw, (rule, what) => void broken.push(`Rule ${rule} (${RULES[rule]}) broke ${now}: ${what}`))
        for (const [i, s] of steps.entries()) {
          now = `at step ${i + 1}, ${s.do}`
          await c.take(s)
        }
        now = 'while the session came to rest after the last step'
        await c.rest()
        if (broken.length > 0) throw new Error(broken.join('\n'))
      },
      RUNS,
    )
    const rare = (Object.keys(AT_LEAST) as Seen[]).filter((what) => (seen.get(what) ?? 0) < AT_LEAST[what])
    expect(rare.map((what) => `${what}: ${seen.get(what) ?? 0} of ${AT_LEAST[what]}`)).toEqual([])
  })
})
