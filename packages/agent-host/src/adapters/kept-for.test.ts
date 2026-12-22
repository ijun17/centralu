import { describe, expect, it } from 'vitest'
import { keptFor } from './kept-for.js'

describe('keptFor', () => {
  it('asks once for callers inside the time, the answer still coming too, and again after it', async () => {
    let at = 0
    let asked = 0
    const get = keptFor(1000, async () => ++asked, () => at)
    const [a, b] = await Promise.all([get(), get()])
    at = 999
    expect([a, b, await get(), asked]).toEqual([1, 1, 1, 1])
    at = 1000
    expect([await get(), asked]).toEqual([2, 2])
  })

  it('asks again after a failed answer', async () => {
    let asked = 0
    const get = keptFor(1000, async () => {
      asked++
      if (asked === 1) throw new Error('no')
      return asked
    }, () => 0)
    await expect(get()).rejects.toThrow('no')
    expect(await get()).toBe(2)
  })

  it('asks again after a null answer, a CLI not found, and keeps the one found after it', async () => {
    let asked = 0
    const get = keptFor(1000, async () => (++asked === 1 ? null : asked), () => 0)
    expect(await get()).toBeNull()
    expect([await get(), await get(), asked]).toEqual([2, 2, 2])
  })

  it('asks again once told to forget', async () => {
    let asked = 0
    const get = keptFor(1000, async () => ++asked, () => 0)
    await get()
    get.forget()
    expect([await get(), asked]).toEqual([2, 2])
  })
})
