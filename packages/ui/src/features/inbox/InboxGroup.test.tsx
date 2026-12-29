import { useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { useHeld } from '../../components/presence.js'
import { FoldedGroup } from './FoldedGroup.js'
import { InboxGroup } from './InboxGroup.js'

describe("a folded group's title", () => {
  it.each([
    [2, 'All mail 4 · 2 unread'],
    [0, 'All mail 4'],
  ])('is one line of text with %i unread (#3439)', (unread, line) => {
    const html = renderToStaticMarkup(<FoldedGroup label="All mail" count={4} unread={unread} open={false} onToggle={() => {}} testId="g">{null}</FoldedGroup>)
    expect(html).toContain(`<span class="readout">${line}</span>`)
  })
})

describe("an Inbox group's title (Q7)", () => {
  it('says how many wait', () => {
    expect(renderToStaticMarkup(<InboxGroup title="Needs your answer" testId="g" count={2} shown={true}>{null}</InboxGroup>)).toContain('Needs your answer<span class="readout">2</span>')
  })

  it('has no title with nothing in it', () => {
    expect(renderToStaticMarkup(<InboxGroup title="To check" testId="g" count={0} shown={false}>{null}</InboxGroup>)).toBe('')
  })

  it('keeps the last count above 0 once none waits', () => {
    function Leaving() {
      const [count, setCount] = useState(2)
      const held = useHeld(count > 0 ? count : null) ?? count
      if (count === 2) setCount(0)
      return <>{held}</>
    }
    expect(renderToStaticMarkup(<Leaving />)).toBe('2')
  })
})
