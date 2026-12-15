import { describe, expect, it } from 'vitest'
import { HeldKeys } from './held-keys.js'

describe('HeldKeys', () => {
  it('holds a key until the last of its overlapping holds lets go, and says which let-go was the last', () => {
    const k = new HeldKeys()
    k.hold('a')
    k.hold('a')
    k.hold('b')
    expect([k.letGo('a'), k.has('a'), k.has('b')]).toEqual([false, true, true])
    expect([k.letGo('a'), k.has('a'), k.has('b')]).toEqual([true, false, true])
  })

  it('a let-go with no hold changes nothing and counts as the last', () => {
    const k = new HeldKeys()
    expect([k.letGo('a'), k.has('a')]).toEqual([true, false])
    k.hold('a')
    expect([k.letGo('a'), k.has('a')]).toEqual([true, false])
  })
})
