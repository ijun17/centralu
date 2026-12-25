import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { GapLine } from './OlderSentinel.jsx'

const shown = (state: { loading: boolean; failed: boolean }) => {
  const html = renderToStaticMarkup(<GapLine {...state} onLoad={() => {}} />)
  return { words: html.replace(/<[^>]+>/g, '|').split('|').filter(Boolean), button: html.includes('<button') }
}

describe('where messages are missing in the middle of a conversation (#3125)', () => {
  it('shows nothing until they load', () => {
    expect(shown({ loading: false, failed: false })).toEqual({ words: [], button: false })
  })

  it('says only that they load, also when the load before failed', () => {
    for (const failed of [false, true]) expect(shown({ loading: true, failed })).toEqual({ words: ['Loading messages…'], button: false })
  })

  it('offers the button once a load failed', () => {
    expect(shown({ loading: false, failed: true })).toEqual({ words: ['Some messages are not loaded', 'Load messages'], button: true })
  })
})
