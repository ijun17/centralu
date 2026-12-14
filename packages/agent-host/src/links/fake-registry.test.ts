import { describe, expect, it } from 'vitest'
import { fakeRegistry } from './fake-registry.test-helpers.js'

describe('the fake registry', () => {
  it('packs its tarballs without holding the event loop', async () => {
    const packages = Array.from({ length: 8 }, (_, i) => ({ name: 'pkg', version: `1.0.${i}`, files: { 'package.json': JSON.stringify({ name: 'pkg', version: `1.0.${i}` }) } }))
    let turns = 0
    let on = true
    const turn = () => {
      turns++
      if (on) setImmediate(turn)
    }
    setImmediate(turn)
    const reg = await fakeRegistry(packages)
    on = false
    await reg.close()
    expect(turns).toBeGreaterThan(0)
  })
})
