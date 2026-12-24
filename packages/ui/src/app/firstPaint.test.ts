import { afterEach, describe, expect, it, vi } from 'vitest'
import { prepareFirstPaint } from './firstPaint.js'

const fontsOf = (...loads: (() => Promise<unknown>)[]) => ({ fonts: new Set(loads.map((load) => ({ load }))) }) as unknown as Pick<Document, 'fonts'>

afterEach(() => {
  vi.useRealTimers()
})

describe('prepareFirstPaint (#850 item 16)', () => {
  it('settles only once every font the page declares is in', async () => {
    vi.useFakeTimers()
    const arrive: (() => void)[] = []
    const late = () => new Promise<void>((resolve) => arrive.push(resolve))
    let settled = false
    void prepareFirstPaint(fontsOf(late, late, late), 60_000).then(() => (settled = true))
    for (const next of arrive) {
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(false)
      next()
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(true)
    expect(arrive).toHaveLength(3)
  })

  it('settles after the wait when a font never arrives, so the window is not left blank', async () => {
    vi.useFakeTimers()
    let settled = false
    void prepareFirstPaint(fontsOf(() => new Promise(() => {})), 3000).then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(2999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toBe(true)
  })

  it('leaves no timer behind once the fonts are in', async () => {
    vi.useFakeTimers()
    await prepareFirstPaint(fontsOf(async () => {}), 3000)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('settles rather than rejects when a font fails, and without a font API at all', async () => {
    await expect(prepareFirstPaint(fontsOf(() => Promise.reject(new Error('404'))), 60_000)).resolves.toBeUndefined()
    await expect(prepareFirstPaint({ fonts: undefined } as unknown as Pick<Document, 'fonts'>, 60_000)).resolves.toBeUndefined()
  })
})
