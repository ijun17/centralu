import { describe, expect, it } from 'vitest'
import { presetFromHub } from './hub-preset.js'

/*
 * An `auto` caller's preset carried from a hub (#1273) runs `auto` here only while this computer's switch is on. No
 * session starts in an untrusted project (#2643), so trust is not read here.
 */
describe('a start carried from a hub', () => {
  const carried = { permissionPreset: 'normal' as const, fromHub: { callerPreset: 'auto' as const } }

  it("takes an auto caller's preset in a trusted project while the switch is on", () => {
    expect(presetFromHub(carried, { hubAuto: true })).toBe('auto')
    expect(presetFromHub(carried, { hubAuto: false })).toBe('normal')
  })
})
