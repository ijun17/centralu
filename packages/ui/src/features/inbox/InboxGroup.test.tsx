import { useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { useHeld } from '../../components/presence.js'
import { InboxGroup } from './InboxGroup.js'

// A group of the Inbox's list (Q7, L7): its title and the count it keeps while the last card that waited leaves

describe("an Inbox group's title (Q7)", () => {
  it('says how many wait', () => {
    expect(renderToStaticMarkup(<InboxGroup title="Needs your answer" testId="g" count={2} shown={true}>{null}</InboxGroup>)).toContain('Needs your answer<span class="readout">2</span>')
  })

  it('has no title with nothing in it', () => {
    expect(renderToStaticMarkup(<InboxGroup title="To check" testId="g" count={0} shown={false}>{null}</InboxGroup>)).toBe('')
  })

  // The count the title holds (`useHeld` of the count while above 0): two waited, then none while the last leaves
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
