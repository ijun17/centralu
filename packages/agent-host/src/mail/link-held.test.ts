/**
 * Mail an earlier build held for its link (`held = 'link'`) never goes now (nothing holds mail for a link, design §9): as the mail starts, each
 * sender is told once with the notice of tasks that did not arrive, and is not told again on the next start. Over a real store.
 */
import { describe, expect, it } from 'vitest'
import { Store } from '../dev-services/store.js'
import { sessionAddress } from '../kernel/address.js'
import { HOST, at, hostWorld } from './host-mail.test-helpers.js'

const THERE = sessionAddress(HOST, 'm1.c')
const ID = `${HOST}.m_01JZZZZZZZZZZZZZZZZZZZZZZ1`

describe('mail an earlier build held for its link', () => {
  it('tells its sender once that it did not arrive, and sends it never', () => {
    const store = new Store()
    store.mailbox.messages.insert(
      {
        id: ID, sender: at('a'), senderProject: 'p1', kind: 'message', body: 'Port the lexer.', origin: 'mail', needsReply: true, replyTo: null, causeId: null,
        depth: 0, urgent: false, facts: {}, choices: null, subject: null, dedupeKey: null, legacyThread: null, createdAt: 1,
      },
      [{ recipient: THERE, recipientProject: null, dueAt: 1, held: 'link' }],
    )
    const told = () => store.mailbox.delivery.unreadFor(at('a')).filter((p) => p.message.body.startsWith('not-arrived'))
    const first = hostWorld({ store })
    expect(told()).toHaveLength(1)
    expect(told()[0]!.message.body).toMatch(new RegExp(`^not-arrived ${ID} to `))
    expect(store.mailbox.messages.recipient(ID, THERE)).toMatchObject({ held: 'link', deliveredAt: null })
    first.stop()
    // The notice was read and swept since: the next start of the mail on the same store tells it no more
    const notice = told()[0]!.message.id
    store.mailbox.messages.deleteRows([{ messageId: notice, recipient: at('a') }])
    expect(store.mailbox.messages.message(notice)).toBeUndefined()
    const next = hostWorld({ store })
    expect(told()).toEqual([])
    next.stop()
    store.close()
  })
})
