import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorMessage } from '@cc/protocol'
import { MINUTE_MS } from '../../kernel/time-constants.js'
import { forAllRuns, type Rng } from '../../property.test-helpers.js'
import { Conversation, type Rule, type Seen, type Step } from './context-conversation.test-helpers.js'

const LENGTH = 80
const RUNS = 2_000

const RULES: Record<Rule, string> = {
  1: 'compacts once the context has grown enough, not before, and then always when asked',
  2: 'a next step arrives once, or the agent is told it is lost',
  3: 'a reminder never names a size from before the last compaction',
  4: 'an answer names the true size, and nothing goes out after a stop or from a host that left',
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
  [16, (r) => ({ do: 'work', grow: r.bool(0.1) ? 'just enough' : r.int(0, 70_000), ms: r.pick([0, 1_000, 4_000]) })],
  [8, (r) => ({ do: 'ask', then: r.bool(0.8) })],
  [3, (r) => ({ do: 'shrinks', to: small(r), by: r.pick(['the tool', 'the tool', 'the person']) })],
  [6, (r) => ({ do: 'compacts', to: r.bool(0.85) ? small(r) : null })],
  [5, (r) => ({ do: 'read', limit: r.bool(0.3) })],
  [8, (r) => ({ do: 'end', how: r.pick(['done', 'done', 'done', 'done', 'done', 'stopped', 'error', 'limit']), read: r.bool() })],
  [5, (r) => ({ do: 'refuse', what: r.pick(['compact', 'compact after a turn']) })],
  [2, (r) => ({ do: 'card', asks: r.pick(['approval', 'question']) })],
  [2, (r) => ({ do: 'answer', by: r.pick(['an event', 'a turn', 'nothing']) })],
  [1, () => ({ do: 'gone' })],
  [1, () => ({ do: 'deleted' })],
  [1, () => ({ do: 'woke' })],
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

const NEXT_STEP_ASKED_WHILE_ANOTHER_IS_ON_ITS_WAY: Step[] = [
  { do: 'begin' },
  { do: 'message' },
  { do: 'shrinks', to: 47_763, by: 'the tool' },
  { do: 'ask', then: true },
  { do: 'end', how: 'done', read: true },
  { do: 'begin' },
  { do: 'restart' },
  { do: 'end', how: 'done', read: false },
  { do: 'begin' },
  { do: 'work', grow: 63_520, ms: 1_000 },
  { do: 'work', grow: 61_082, ms: 1_000 },
  { do: 'ask', then: true },
  { do: 'swap', left: 'limit' },
]

const STOPPED_WHILE_THE_NEXT_STEP_IS_ON_ITS_WAY: Step[] = [
  { do: 'begin' },
  { do: 'work', grow: 90_000, ms: 1_000 },
  { do: 'ask', then: true },
  { do: 'end', how: 'done', read: true },
  { do: 'begin' },
  { do: 'restart' },
  { do: 'end', how: 'done', read: false },
  { do: 'time', ms: 31 * MINUTE_MS },
  { do: 'begin' },
  { do: 'end', how: 'limit', read: false },
]

const HOST_LEAVES_AS_A_STOPPED_STEP_IS_HELD_AND_A_NOTE_WAITS: Step[] = [
  { do: 'takes', notes: 'not now' },
  { do: 'begin' },
  { do: 'work', grow: 90_000, ms: 1_000 },
  { do: 'ask', then: true },
  { do: 'end', how: 'stopped', read: true },
  { do: 'begin' },
  { do: 'ask', then: true },
  { do: 'end', how: 'done', read: true },
  { do: 'begin' },
  { do: 'hook', asked: true },
  { do: 'compacts', to: 5_000 },
  { do: 'end', how: 'done', read: true },
  { do: 'begin' },
  { do: 'end', how: 'stopped', read: false },
  { do: 'swap', left: 'nothing' },
]

const REFUSED_AFTER_ANOTHER_TURN: Step[] = [
  { do: 'begin' },
  { do: 'message' },
  { do: 'work', grow: 90_000, ms: 1_000 },
  { do: 'ask', then: true },
  { do: 'end', how: 'done', read: true },
  { do: 'begin' },
  { do: 'end', how: 'done', read: true },
  { do: 'refuse', what: 'compact' },
]

const COMPACTS_AFTER_A_REFUSED_MESSAGE: Step[] = [
  { do: 'begin' },
  { do: 'work', grow: 90_000, ms: 1_000 },
  { do: 'ask', then: true },
  { do: 'end', how: 'done', read: true },
  { do: 'message' },
  { do: 'refuse', what: 'message' },
  { do: 'begin' },
  { do: 'compacts', to: 5_000 },
  { do: 'end', how: 'done', read: true },
]

const A_STEP_ON_ITS_WAY_AND_ANOTHER_ASKED: Step[] = [
  { do: 'begin' },
  { do: 'work', grow: 90_000, ms: 1_000 },
  { do: 'ask', then: true },
  { do: 'end', how: 'done', read: true },
  { do: 'restart' },
  { do: 'refuse', what: 'compact' },
  { do: 'begin' },
  { do: 'work', grow: 0, ms: 1_000 },
]

const HOST_LEAVES_WITH_A_STEP_IN_THE_WORDS_OF_ONE_ON_ITS_WAY: Step[] = [
  ...A_STEP_ON_ITS_WAY_AND_ANOTHER_ASKED,
  { do: 'ask', then: 'in the same words' },
  { do: 'end', how: 'done', read: true },
  { do: 'letGo' },
  { do: 'swap', left: 'nothing' },
]

const STOPPED_WITH_TWO_STEPS_ON_THEIR_WAY: Step[] = [
  ...A_STEP_ON_ITS_WAY_AND_ANOTHER_ASKED,
  { do: 'ask', then: true },
  { do: 'end', how: 'done', read: true },
  { do: 'refuse', what: 'compact' },
  { do: 'begin' },
  { do: 'end', how: 'stopped', read: false },
]

const FIXED = {
  NEXT_STEP_ASKED_WHILE_ANOTHER_IS_ON_ITS_WAY,
  STOPPED_WHILE_THE_NEXT_STEP_IS_ON_ITS_WAY,
  HOST_LEAVES_AS_A_STOPPED_STEP_IS_HELD_AND_A_NOTE_WAITS,
  REFUSED_AFTER_ANOTHER_TURN,
  COMPACTS_AFTER_A_REFUSED_MESSAGE,
  HOST_LEAVES_WITH_A_STEP_IN_THE_WORDS_OF_ONE_ON_ITS_WAY,
  STOPPED_WITH_TWO_STEPS_ON_THEIR_WAY,
}

const AT_LEAST = {
  message: 5_000, begin: 8_000, work: 9_000, ask: 2_000, shrinks: 900, compacts: 300, read: 3_000, end: 8_000, refuse: 30, card: 600, answer: 400, gone: 700, deleted: 650, woke: 270, back: 700, swap: 800, reset: 300, blank: 600, time: 8_000, background: 200, takes: 1_000, hook: 1_000, restart: 600, letGo: 600, model: 800, renamed: 700, setting: 800,
  'sent after a compaction': 100, 'step arrived': 500, 'reminder told': 600, 'reminder waited': 100, refusal: 1_000, 'refused after another turn': 15, 'stopped with a request': 200, 'own compaction': 200, 'marked turn': 300, 'unmarked turn': 8_000, 'second reminder': 100, 'share told before a restart': 70, 'older reading left out': 200, 'estimate shown': 2_000, 'limit read': 1_000, 'window forgotten': 40,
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
    const play = async (steps: readonly Step[]) => {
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
    }
    const red: string[] = []
    for (const [name, steps] of Object.entries(FIXED)) await play(steps).catch((err: unknown) => red.push(`${name}: ${errorMessage(err)}`))
    expect(red).toEqual([])
    await forAllRuns(anyStep, LENGTH, play, RUNS)
    expect(console.error).not.toHaveBeenCalledWith(expect.stringMatching(/sweep failed/))
    const rare = (Object.keys(AT_LEAST) as Seen[]).filter((what) => (seen.get(what) ?? 0) < AT_LEAST[what])
    expect(rare.map((what) => `${what}: ${seen.get(what) ?? 0} of ${AT_LEAST[what]}`)).toEqual([])
  })
})
