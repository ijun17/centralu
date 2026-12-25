import { describe, expect, it } from 'vitest'
import { oneAtATime } from './oneAtATime.js'
import { createLoader, type Loaded } from './useLoad.js'

describe('a poll whose answers take longer than its interval (#3104)', () => {
  it('shows each answer, and asks again only once the last one is there', async () => {
    let shown: Loaded<string> = { data: undefined, error: null, loading: false }
    const loader = createLoader<string>((update) => (shown = update(shown)))
    const answers: ((text: string) => void)[] = []
    const poll = oneAtATime()
    const tick = () => poll(() => loader.read(() => new Promise<string>((resolve) => answers.push(resolve)), true))
    tick()
    tick()
    tick()
    expect(answers).toHaveLength(1)
    answers[0]?.('waiting for the code')
    await new Promise((r) => setImmediate(r))
    expect(shown.data).toBe('waiting for the code')
    tick()
    expect(answers).toHaveLength(2)
  })
})
