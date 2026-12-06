import { describe, expect, it } from 'vitest'
import { MailItem } from './entities/mail.js'
import { RpcMethods } from './commands.js'

describe("a hub's offer (#2268)", () => {
  it("an offer's answer names the machine's id in mail with no more room than any other id", () => {
    const answer = RpcMethods['host.hubOffer'].result
    expect(answer.parse({ ok: true, mail: true, host: 'hub-bbbb2222' })).toMatchObject({ host: 'hub-bbbb2222' })
    expect(answer.safeParse({ ok: true, host: 'x'.repeat(201) }).success).toBe(false)
    // An older machine says none
    expect(answer.parse({ ok: true, mail: true })).not.toHaveProperty('host')
  })
})

const party = { address: 'session:h/s1', kind: 'session' }
const message = (over: Record<string, unknown>) => ({ id: 'm1', sender: party, to: party, body: 'Which?', createdAt: 1, ...over })

describe('a mail’s choices (#1630, design §5.2)', () => {
  it('reads as many strings as the sender gave (design §5.2 caps none), and shows the mail without them when a shape this build cannot read comes, keeping the rest', () => {
    expect(MailItem.parse(message({ choices: ['main', 'dev'] })).choices).toEqual(['main', 'dev'])
    expect(MailItem.parse(message({ choices: ['1', '2', '3', '4', '5', '6', '7'] })).choices).toHaveLength(7)
    expect(MailItem.parse(message({ choices: ['only'] })).choices).toEqual(['only'])
    for (const choices of [[], 'main', [1, 2], { a: 1 }]) {
      const read = MailItem.parse(message({ choices }))
      expect(read.choices).toBeUndefined()
      expect(read).toMatchObject({ id: 'm1', body: 'Which?' })
    }
  })
})
