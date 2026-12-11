import { describe, expect, it } from 'vitest'
import { shownFirst } from './shownFirst.js'

/** A field held in a variable, and a host whose answers the test hands out in any order */
function setup(key: string, start: number) {
  let screen = start
  const answers: { ok: () => void; no: () => void }[] = []
  const field = { key, read: () => screen, write: (v: number) => (screen = v) }
  const write = (v: number) =>
    shownFirst(field, v, () => new Promise<void>((ok, no) => answers.push({ ok: () => ok(), no: () => no(new Error('refused')) }))).catch(() => {})
  return { write, answers, screen: () => screen, set: (v: number) => (screen = v) }
}

describe('a field shown first (#2786)', () => {
  it('shows each write at once', () => {
    const f = setup('a', 1)
    void f.write(2)
    expect(f.screen()).toBe(2)
  })

  it('goes back to what the host holds when the last write out is refused after an earlier one was taken', async () => {
    const f = setup('b', 1)
    const one = f.write(2)
    const two = f.write(3)
    f.answers[0]!.ok()
    f.answers[1]!.no()
    await Promise.all([one, two])
    expect(f.screen()).toBe(2)
  })

  it('keeps the later write when the answers to two taken writes land out of order', async () => {
    const f = setup('c', 1)
    const one = f.write(2)
    const two = f.write(3)
    f.answers[1]!.ok()
    await two
    f.answers[0]!.ok()
    await one
    expect(f.screen()).toBe(3)
  })

  it('leaves a change from elsewhere alone', async () => {
    const f = setup('d', 1)
    const one = f.write(2)
    f.set(7)
    f.answers[0]!.no()
    await one
    expect(f.screen()).toBe(7)
  })
})
