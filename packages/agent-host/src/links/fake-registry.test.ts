import { describe, expect, it } from 'vitest'
import { fakeRegistry } from './fake-registry.test-helpers.js'

describe('the fake registry', () => {
  it('packs its tarballs without holding the event loop', async () => {
    let longest = 0
    let last = performance.now()
    let on = true
    const tick = () => {
      const now = performance.now()
      longest = Math.max(longest, now - last)
      last = now
      if (on) setImmediate(tick)
    }
    setImmediate(tick)
    const t0 = performance.now()
    const reg = await fakeRegistry(Array.from({ length: 8 }, (_, i) => ({ name: 'pkg', version: `1.0.${i}`, files: { 'package.json': JSON.stringify({ name: 'pkg', version: `1.0.${i}` }) } })))
    const end = performance.now()
    const total = end - t0
    longest = Math.max(longest, end - last)
    on = false
    await reg.close()
    expect(longest).toBeLessThan(total / 2)
  })
})
