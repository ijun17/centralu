/**
 * The mock mailbox (design §8): what a screen built against it sees. It keeps the host's rules a screen shows (tooling/mail-mock-parity.test.ts
 * holds them to the host's), and the events a change sends.
 */
import { describe, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { createMockPlatform } from './index.js'
import { mockSessionParty } from './mail.js'

const worker = mockSessionParty('s1', 'Parser')

describe('the mock mailbox', () => {
  it('waits on the person for a mail that needs their reply, reads it once opened, and tells the screen when it changes', async () => {
    const p = createMockPlatform()
    const heard: NormalizedEvent[] = []
    p.agents.subscribe((e) => void heard.push(e))
    const id = p.seedMail({ from: worker, body: 'main or release?' })
    expect(heard).toEqual([{ type: 'mail_changed', toPerson: true }])
    expect((await p.mail.inbox()).waiting).toMatchObject([{ id, unread: true, needsReply: true, sender: { name: 'Parser' } }])
    expect((await p.mail.read(id)).mail.body).toBe('main or release?')
    expect((await p.mail.inbox()).waiting).toMatchObject([{ id, unread: false, needsReply: true }])
  })

  it('opens a mail with the one it answers and its replies', async () => {
    const p = createMockPlatform()
    const first = p.seedMail({ from: worker, body: 'a', needsReply: false })
    const second = p.seedMail({ from: worker, body: 'b', replyTo: first })
    const { id: answer } = await p.mail.answer(second, 'c')
    const opened = await p.mail.read(second)
    expect(opened.answers?.id).toBe(first)
    expect(opened.replies.map((r) => r.id)).toEqual([answer])
  })

  it('pages every mail of the person newest first', async () => {
    const p = createMockPlatform()
    const ids = Array.from({ length: 52 }, (_, i) => p.seedMail({ from: worker, body: `m${i}`, needsReply: false }))
    const first = await p.mail.inbox()
    expect(first.feed).toHaveLength(50)
    expect(first.older).toBe(true)
    const next = await p.mail.inbox(first.feed.at(-1)!.id)
    expect(next.feed.map((m) => m.id)).toEqual([ids[1], ids[0]])
    expect(next.older).toBe(false)
  })

  it('a reply takes the mark off and keeps the choice picked; words alone answer a mail with choices, picking none of them', async () => {
    const p = createMockPlatform()
    // Mail kinds (docs/plans/mail-kinds.md §4): words are an answer without a choice
    const worded = p.seedMail({ from: worker, body: 'Which branch?', choices: ['main', 'dev'] })
    const { id: words } = await p.mail.answer(worded, 'neither, a new one')
    expect((await p.mail.read(words)).mail).toMatchObject({ body: 'neither, a new one', choice: null, replyTo: worded })
    expect((await p.mail.read(worded)).mail).toMatchObject({ needsReply: false, answered: true })
    await expect(p.mail.answer(worded, 'x', 3)).rejects.toMatchObject({ code: 'refused' })
    const id = p.seedMail({ from: worker, body: 'Which?', choices: ['main', 'dev'] })
    const { id: sent } = await p.mail.answer(id, 'dev', 2)
    expect((await p.mail.inbox()).waiting).toEqual([])
    expect((await p.mail.read(sent)).mail).toMatchObject({ sender: { address: 'person' }, to: { name: 'Parser' }, choice: { n: 2, text: 'dev' }, replyTo: id })
    expect((await p.mail.read(id)).mail).toMatchObject({ needsReply: false, answered: true })
  })

  it('Done takes the mark off without a reply, and a mail that is not there is refused', async () => {
    const p = createMockPlatform()
    const id = p.seedMail({ from: worker, body: 'q' })
    await p.mail.done(id)
    expect((await p.mail.inbox()).waiting).toEqual([])
    expect((await p.mail.read(id)).mail).toMatchObject({ needsReply: false, answered: false, unread: false })
    await expect(p.mail.read('nope')).rejects.toMatchObject({ code: 'refused' })
  })
})
