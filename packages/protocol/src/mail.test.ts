import { describe, expect, it } from 'vitest'
import { MailItem } from './entities/mail.js'
import { RpcMethods } from './commands.js'
import { HubMethods } from './machines-hub.js'

describe("a hub's offer (#2268)", () => {
  it("an offer's answer names the machine's id in mail with no more room than any other id", () => {
    const answer = RpcMethods['host.hubOffer'].result
    expect(answer.parse({ ok: true, mail: true, host: 'hub-bbbb2222' })).toMatchObject({ host: 'hub-bbbb2222' })
    expect(answer.safeParse({ ok: true, host: 'x'.repeat(201) }).success).toBe(false)
    expect(answer.parse({ ok: true, mail: true })).not.toHaveProperty('host')
  })
})

describe('mail kinds between linked machines (#2689)', () => {
  const offer = { hub: { id: 'hub-0000000a', name: 'Hub mac', label: 'hub-mac' }, mail: true, you: 'm1' }
  const sent = { sessionId: 's1', to: 'h1', text: 'main' }
  const ok = { ok: true, messageId: 'm1', to: 'h1', address: 'session:h/h1' }

  it('reads `mailKinds`, `ends` and `ended` when a peer sends them, and an older peer that sends none', () => {
    expect(HubMethods['hub.mail'].params.parse({ ...sent, ends: false }).ends).toBe(false)
    expect(RpcMethods['host.mail'].params.parse({ ...sent, from: 'session:h/h1', ends: true }).ends).toBe(true)
    expect(HubMethods['hub.mail'].result.parse({ ...ok, ended: false })).toMatchObject({ ended: false })
    expect(RpcMethods['host.mail'].result.parse({ ...ok, ended: true })).toMatchObject({ ended: true })
    expect(RpcMethods['host.hubOffer'].params.parse({ ...offer, mailKinds: true }).mailKinds).toBe(true)
    expect(RpcMethods['host.hubOffer'].result.parse({ ok: true, mail: true, mailKinds: true })).toMatchObject({ mailKinds: true })
    expect(HubMethods['hub.mail'].params.parse(sent)).not.toHaveProperty('ends')
    expect(HubMethods['hub.mail'].result.parse(ok)).not.toHaveProperty('ended')
    expect(RpcMethods['host.hubOffer'].params.parse(offer)).not.toHaveProperty('mailKinds')
    expect(RpcMethods['host.hubOffer'].result.parse({ ok: true, mail: true })).not.toHaveProperty('mailKinds')
  })
})

const party = { address: 'session:h/s1', kind: 'session' }
const message = (over: Record<string, unknown>) => ({ id: 'm1', sender: party, to: party, body: 'Which?', createdAt: 1, ...over })

describe('a mail’s kind (#2985)', () => {
  it('reads ask, answer and note, and a mail from an older host or a kind this build does not know as one without a kind', () => {
    for (const kind of ['ask', 'answer', 'note']) expect(MailItem.parse(message({ kind })).kind).toBe(kind)
    expect(MailItem.parse(message({})).kind).toBeUndefined()
    expect(MailItem.parse(message({ kind: 'task' }))).toMatchObject({ id: 'm1', body: 'Which?', kind: undefined })
  })

  it('reads a peek at a mail as that mail, and refuses a peek with no mail', () => {
    expect(RpcMethods['mail.peek'].params.parse({ id: 'hub-aaaaaaaa.m_1' })).toEqual({ id: 'hub-aaaaaaaa.m_1' })
    expect(RpcMethods['mail.peek'].result.parse({ mail: message({ kind: 'note' }) }).mail).toMatchObject({ id: 'm1', kind: 'note', unread: false })
    expect(RpcMethods['mail.peek'].result.safeParse({}).success).toBe(false)
  })
})

describe('a mail’s choices (#1630)', () => {
  it('reads as many strings as the sender gave, with no cap, and shows the mail without them when a shape this build cannot read comes, keeping the rest', () => {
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
