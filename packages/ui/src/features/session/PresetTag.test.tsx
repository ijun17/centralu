import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { PresetTag } from './PresetTag.jsx'

describe('PresetTag (#2213)', () => {
  const html = (preset: 'ask' | 'auto', startedFromHub: boolean | undefined) =>
    renderToStaticMarkup(<PresetTag preset={preset} startedFromHub={startedFromHub} testId="session-preset" />)

  it('says the preset of a session a linked computer started when it is not the default, and nothing otherwise', () => {
    expect(html('ask', true)).toMatch(/data-preset="ask"[^>]*>ask</)
    expect(html('auto', true)).toBe('')
    expect(html('ask', false)).toBe('')
    expect(html('ask', undefined)).toBe('')
  })
})
