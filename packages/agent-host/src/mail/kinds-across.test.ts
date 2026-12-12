import { describe, expect, it } from 'vitest'
import { forPeer } from './kinds-across.js'
import { remoteMail } from './remote-mail.js'
import { acrossWhy } from './across.js'

/** What a send's kind fields become for a peer (docs/plans/mail-kinds.md §5): all of them for one that reads kinds, today's reply or a new mail for an older one */

const withChoices = (id: string) => id === 'h.m_choices'

describe('forPeer', () => {
  it('gives a peer that reads kinds every field, and a new mail as it is to any peer', () => {
    expect(forPeer({ text: 'q', replyTo: 'h.m_1', ends: false }, true, withChoices)).toEqual({ text: 'q', replyTo: 'h.m_1', ends: false })
    expect(forPeer({ text: 'q' }, false, withChoices)).toEqual({ text: 'q' })
  })

  // #2780: a hub passing it on to an older machine keeps no copy of the ask, so the sender, which has one, says it
  it('gives every peer an answer in words to an ask with choices with choice 0, and an ask or a note said in reply none', () => {
    expect(forPeer({ text: 'main', replyTo: 'h.m_choices', ends: true }, true, withChoices)).toEqual({ text: 'main', replyTo: 'h.m_choices', ends: true, choice: 0 })
    expect(forPeer({ text: 'Which?', replyTo: 'h.m_choices', ends: false }, true, withChoices)).toEqual({ text: 'Which?', replyTo: 'h.m_choices', ends: false })
    const relayed = forPeer({ text: 'main', replyTo: 'h.m_choices', ends: true }, true, withChoices)
    expect(forPeer(relayed, false, () => false)).toEqual({ text: 'main', replyTo: 'h.m_choices', choice: 0 })
  })

  it('gives an older peer an answer as its reply, with choice 0 when it answers an ask with choices in words', () => {
    expect(forPeer({ text: 'main', replyTo: 'h.m_1', ends: true }, false, withChoices)).toEqual({ text: 'main', replyTo: 'h.m_1' })
    expect(forPeer({ text: 'main', replyTo: 'h.m_choices', ends: true }, undefined, withChoices)).toEqual({ text: 'main', replyTo: 'h.m_choices', choice: 0 })
    expect(forPeer({ text: 'main', replyTo: 'h.m_choices', choice: 2 }, false, withChoices)).toEqual({ text: 'main', replyTo: 'h.m_choices', choice: 2 })
  })

  it('gives an older peer an ask or a note said in reply as a new mail headed with what it was said to, so it settles nothing there', () => {
    expect(forPeer({ text: 'Which branch?', replyTo: 'h.m_1', ends: false }, false, withChoices)).toEqual({ text: 'Re h.m_1: Which branch?' })
  })
})

describe('choices sent to another computer (owner, #2813)', () => {
  it('are checked here before anything goes: outside the bounds nothing is asked of the other side', async () => {
    const asked: unknown[] = []
    const across = { send: async (...a: unknown[]) => (asked.push(a), { ok: true as const, messageId: 'm', address: 'x', ended: null, withdrawn: [] }) }
    const impl = remoteMail(across as unknown as Parameters<typeof remoteMail>[0], { replyOf: () => { throw new Error('unused') } }, (id) => id)
    await expect(impl.send('s', { to: 'h2.s', text: 'Which?', needsReply: true, choices: ['one'] })).rejects.toMatchObject({ refusal: { why: 'bad_choices' } })
    expect(asked).toEqual([])
  })

  it('are refused to a peer in a word an older build knows', () => {
    expect(acrossWhy({ why: 'bad_choices' })).toBe('bad_value')
  })
})
