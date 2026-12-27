import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { LoadFailure } from '../../../store/state/conversation.js'
import { LoadWords } from './LoadLine.jsx'

const shown = (failure: LoadFailure | null, waitsFor: string | null = null) => {
  const html = renderToStaticMarkup(<LoadWords failure={failure} waitsFor={waitsFor} />)
  return { words: html.replace(/<[^>]+>/g, ''), tooltip: / title="([^"]*)"/.exec(html)?.[1] }
}

describe('the line where messages are missing (#3170)', () => {
  it('draws a skeleton while they load, without words', () => {
    expect(shown(null).words).toBe('')
    expect(renderToStaticMarkup(<LoadWords failure={null} waitsFor={null} />)).toContain('aria-label="Loading messages"')
  })

  it('says why they do not load once that is known in plain words', () => {
    expect(shown({ reason: 'no answer yet', raw: 'RPC timed out: messages.load' })).toEqual({ words: 'Could not load messages: no answer yet. Trying again…', tooltip: 'RPC timed out: messages.load' })
  })

  it('keeps a reason it has no plain words for in the tooltip', () => {
    expect(shown({ reason: null, raw: 'SQLITE_BUSY' })).toEqual({ words: 'Could not load messages. Trying again…', tooltip: 'SQLITE_BUSY' })
  })

  it('names the computer it waits for, whatever failed', () => {
    for (const failure of [null, { reason: null, raw: 'x' }]) expect(shown(failure, 'Box').words).toBe('Waiting for Box')
  })
})
