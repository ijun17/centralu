import { useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { MailItem } from '@cc/protocol/client'
import type { WaitingRow } from './inboxList.js'
import { useLeavingCards } from './useLeavingCards.js'

/*
 * The list's rows are derived on every render (`arrangeInbox` over a moving clock): a new array each time, with the same
 * content. A hook that compares them by identity sets state on every render pass and never settles. These tests render a
 * component that makes its rows afresh each pass: compared by keys it settles in one pass; by identity, React stops at
 * its limit of render passes.
 */

const party = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
const mail = (id: string): MailItem => ({ id, sender: party, to: party, body: 'Which?', replyTo: null, choice: null, createdAt: 0, unread: true, needsReply: true, answered: false, chainSize: 1 })
const rows = (...ids: string[]): WaitingRow[] => ids.map((id) => ({ kind: 'mail', mail: mail(id) }))

describe('the cards on their way out (#2229)', () => {
  it('a list rebuilt on every pass with the same rows settles: a pass for the change that forced it and none of its own', () => {
    let passes = 0
    let seen: ReturnType<typeof useLeavingCards> = []
    function Probe() {
      passes += 1
      // A second pass, as the clock moving makes the Inbox render again, with the rows made afresh
      const [again, setAgain] = useState(false)
      if (!again) setAgain(true)
      seen = useLeavingCards(rows('a', 'b'))
      return null
    }
    renderToStaticMarkup(<Probe />)
    expect(passes).toBe(2)
    expect(seen.map((s) => [s.row.kind === 'mail' ? s.row.mail.id : '', s.place])).toEqual([['a', 0], ['b', 1]])
  })
})
