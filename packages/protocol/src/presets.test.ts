import { describe, expect, it } from 'vitest'
import { lowestPreset, presetFromHub, presetWithin, readPreset } from './entities/presets.js'

describe('reading a preset', () => {
  it('reads auto as auto and anything else as ask: an older build’s safe, normal or edits, a newer one’s, or nothing', () => {
    expect(readPreset('auto')).toBe('auto')
    for (const v of ['ask', 'safe', 'normal', 'edits', 'bypass', '', null, undefined, 3]) expect(readPreset(v)).toBe('ask')
  })
})

describe('the preset order', () => {
  it('a child may have the parent’s preset or less, never more', () => {
    expect(presetWithin('ask', 'ask')).toBe(true)
    expect(presetWithin('ask', 'auto')).toBe(true)
    expect(presetWithin('auto', 'auto')).toBe(true)
    expect(presetWithin('auto', 'ask')).toBe(false)
  })

  it('the lowest of several is ask when any is, and auto for none', () => {
    expect(lowestPreset('auto', 'ask', 'auto')).toBe('ask')
    expect(lowestPreset('auto', 'auto')).toBe('auto')
    expect(lowestPreset()).toBe('auto')
  })
})

describe('a start carried from a hub', () => {
  const carried = { permissionPreset: 'ask' as const, fromHub: { callerPreset: 'auto' as const } }

  it("takes an auto caller's preset in a trusted project while the switch is on", () => {
    expect(presetFromHub(carried, { hubAuto: true })).toBe('auto')
    expect(presetFromHub(carried, { hubAuto: false })).toBe('ask')
  })
})
