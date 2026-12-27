import { describe, expect, it } from 'vitest'
import { remoteMail } from './remote-mail.js'
import { acrossWhy } from './across.js'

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
