import { describe, expect, it } from 'vitest'
import { asksAbout, lowestPreset, PermissionPreset, PRESET_ASKS, presetWithin, readPreset, type PresetAction } from './entities/presets.js'

/**
 * The two presets and the one table of which of Centralu's own actions raise a card under each (entities/presets.ts,
 * owner 12-06). The table is read whole here, so a changed row fails this test until it is said again
 */

describe('the preset table (PRESET_ASKS)', () => {
  it('cards under ask what it always did, and under auto only a start on a machine that does not take auto', () => {
    const cards = (preset: PermissionPreset, risky: boolean) =>
      (Object.keys(PRESET_ASKS[preset]) as PresetAction[]).filter((a) => asksAbout(preset, a, risky)).sort()
    expect(cards('ask', true)).toEqual(['appTool', 'cloneProject', 'handoff', 'machineStart', 'projectAccess', 'updateApply'])
    expect(cards('ask', false)).toEqual(['cloneProject', 'machineStart', 'projectAccess', 'updateApply'])
    expect(cards('auto', true)).toEqual(['machineStart'])
    expect(cards('auto', false)).toEqual([])
  })

  it('has the same actions under both presets', () => {
    expect(Object.keys(PRESET_ASKS.auto).sort()).toEqual(Object.keys(PRESET_ASKS.ask).sort())
    expect(Object.keys(PRESET_ASKS).sort()).toEqual([...PermissionPreset.options].sort())
  })
})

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
