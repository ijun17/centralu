import { describe, expect, it } from 'vitest'
import { flagSetting } from './settings.js'

describe('flagSetting (#850)', () => {
  function settings(initial: Record<string, string> = {}) {
    const kv = new Map(Object.entries(initial))
    return { kv, appSetting: (k: string) => kv.get(k) ?? null, setAppSetting: (k: string, v: string) => void kv.set(k, v) }
  }

  it('reads true and false as written, and anything else as the default', () => {
    const s = settings({ on: 'true', off: 'false', odd: '1' })
    expect(flagSetting(s, 'on', false).read()).toBe(true)
    expect(flagSetting(s, 'off', true).read()).toBe(false)
    expect(flagSetting(s, 'odd', true).read()).toBe(true)
    expect(flagSetting(s, 'odd', false).read()).toBe(false)
    expect(flagSetting(s, 'never', true).read()).toBe(true)
  })

  it('writes the strings an older build reads', () => {
    const s = settings()
    flagSetting(s, 'k', true).write(false)
    expect(s.kv.get('k')).toBe('false')
    flagSetting(s, 'k', true).write(true)
    expect(s.kv.get('k')).toBe('true')
  })
})
