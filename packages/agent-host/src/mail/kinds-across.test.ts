import { describe, expect, it } from 'vitest'
import { forPeer } from './kinds-across.js'
import { remoteMail } from './remote-mail.js'
import { acrossWhy } from './across.js'

const withChoices = (id: string) => id === 'h.m_choices'

describe('forPeer', () => {
  it('gives a peer every field of a reply, and a new mail as it is', () => {
    expect(forPeer({ text: 'q', replyTo: 'h.m_1', ends: false }, withChoices)).toEqual({ text: 'q', replyTo: 'h.m_1', ends: false })
    expect(forPeer({ text: 'q' }, withChoices)).toEqual({ text: 'q' })
  })

  it('gives an answer in words to an ask with choices with choice 0, and an ask or a note said in reply none', () => {
    expect(forPeer({ text: 'main', replyTo: 'h.m_choices', ends: true }, withChoices)).toEqual({ text: 'main', replyTo: 'h.m_choices', ends: true, choice: 0 })
    expect(forPeer({ text: 'Which?', replyTo: 'h.m_choices', ends: false }, withChoices)).toEqual({ text: 'Which?', replyTo: 'h.m_choices', ends: false })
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
