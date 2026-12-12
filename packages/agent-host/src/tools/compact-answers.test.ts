import { describe, expect, it } from 'vitest'
import { compactAnswer } from './compact-texts.js'

/*
 * B20: a request to compact answers with a fact, and the sessions tool words it as the session worded it before the fact
 * existed (F8). The golden file was written from that code, one fact and its answer per pair of lines
 */
// The floor the host compacts over (COMPACT_FLOOR_TOKENS, which sessions/context/self-compaction.test.ts holds to this one)
const FLOOR = 100_000
const REPLACED = [null, { focus: false, then: false }, { focus: true, then: false }, { focus: false, then: true }, { focus: true, then: true }]
const OUTCOMES: Parameters<typeof compactAnswer>[0][] = [
  { state: 'not_known' },
  { state: 'no_command' },
  { state: 'then_too_long', length: 4321, max: 4000 },
  { state: 'under_floor', used: 42_400, floor: FLOOR },
  { state: 'refused_again', used: null, floor: FLOOR },
  ...[false, true].flatMap((focus) => (['new', 'replaces', 'dropped', 'none'] as const).map((then) => ({ state: 'joined' as const, focus, then }))),
  ...[false, true].flatMap((then) => [false, true].flatMap((aside) => REPLACED.map((replaced) => ({ state: 'asked' as const, then, aside, replaced, floor: FLOOR })))),
]

describe("the compact request's answers (B20)", () => {
  it('read as they did, for every fact a request comes to', async () => {
    const lines = OUTCOMES.flatMap((o) => [JSON.stringify(o), `  ${JSON.stringify(compactAnswer(o))}`])
    await expect(lines.join('\n') + '\n').toMatchFileSnapshot('./compact-answers.golden.txt')
  })
})
