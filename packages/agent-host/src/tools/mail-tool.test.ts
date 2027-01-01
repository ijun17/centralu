import { describe, expect, it } from 'vitest'
import type { MailTo, MailPort } from '../mail/port.js'
import { runTool } from './runner.js'
import { MAIL_TEXTS } from './mail-texts.js'
import { MailRefused } from '../mail/port.js'
import type { MailRow } from '../dev-services/store/mailbox.js'
import { shortId } from '../kernel/session-ref.js'
import { ARCHIVED, ASSISTANT, CHILD, HEIR, PARENT, contextFor, world, type Calls } from './tools.test-helpers.js'

const addressOf = (id: string) => `session:h/${id}`

const MAIL = { id: 'h.m_9', body: 'port the lexer' } as MailRow

const partyId = (to: MailTo) => (typeof to === 'object' ? ('sessionId' in to ? to.sessionId : to.shownId) : to)

function mailbox(calls: Calls, name = 'worker'): MailPort {
  const no = () => Promise.reject(new Error('not here'))
  const notHere = () => {
    throw new Error('not here')
  }
  return {
    view: () => ({ me: addressOf(PARENT), starter: null, party: (a) => ({ name: a.endsWith(HEIR) ? 'release notes' : name, id: a.slice(-36, -28) }), message: () => null, owed: () => null, later: () => null }),
    send: async (_caller, input) => {
      calls.push({ name: 'send', args: [{ ...input, to: partyId(input.to) }] })
      return { id: 'h.m_1', to: addressOf(input.to === 'assistant' ? ASSISTANT : partyId(input.to)), owed: null }
    },
    reply: no,
    handled: no,
    read: no,
    unread: async () => ({ items: [], more: 0 }),
    find: async () => [],
    schedules: { add: notHere, list: () => [], remove: notHere },
  }
}

const send = (from: string, to: string, more: Record<string, unknown> = {}, name?: string) => {
  const calls: Calls = []
  const ctx = contextFor(from, world(), { mail: mailbox(calls, name) })
  return runTool(ctx, 'mail', { action: 'send', args: { to, kind: 'ask', text: 'hello', ...more } }).then((r) => ({ ...r, calls }))
}

describe('mail send', () => {
  it('sends to a short id as the whole id, and says it wakes the sender on the answer', async () => {
    const r = await send(PARENT, shortId(CHILD))
    expect(r.text).toBe('Sent to "worker" (c2000000) as h.m_1. You are woken when it answers; meanwhile do other work or end your turn. To see how it is going without interrupting it: sessions(action="read", args={sessionId: "c2000000"}).')
    expect(r.calls[0]?.args[0]).toMatchObject({ to: CHILD, needsReply: true })
  })

  it('offers to read only a session the sender may read: its child, not the Assistant, whose conversation no other session reads (#2749 item 5)', async () => {
    expect((await send(PARENT, shortId(CHILD))).text).toContain(' To see how it is going without interrupting it: sessions(action="read", args={sessionId: "c2000000"}).')
    expect((await send(PARENT, 'assistant')).text).toBe(`Sent to "worker" (${shortId(ASSISTANT)}) as h.m_1. You are woken when it answers; meanwhile do other work or end your turn.`)
  })

  it('names a session as every answer does, an unnamed one as "Untitled"', async () => {
    expect((await send(PARENT, shortId(CHILD), {}, '')).text).toMatch(/^Sent to "Untitled" \(c2000000\) as h\.m_1\./)
    const by = { name: '', id: 'c2000000' }
    expect(MAIL_TEXTS.stoppedWithout(MAIL, by, { why: 'person' })).toMatch(/^\[Centralu\] Notice: "Untitled" \(c2000000\) was stopped/)
  })

  it('says a note needs no answer', async () => {
    expect((await send(PARENT, shortId(CHILD), { kind: 'note' })).text).toBe('Sent to "worker" (c2000000) as h.m_1, a note. It needs no answer.')
  })

  it('takes no send without kind: the call is answered with the action\'s help', async () => {
    const calls: Calls = []
    const ctx = contextFor(PARENT, world(), { mail: mailbox(calls) })
    const r = await runTool(ctx, 'mail', { action: 'send', args: { to: shortId(CHILD), text: 'hello' } })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('kind is required')
    expect(calls).toEqual([])
  })

  it('sends nothing to a name, and lists the sessions it may mean', async () => {
    const r = await send(PARENT, 'fix tests')
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/^Not sent: a session is named by its id/)
    expect(r.text).toContain('Instead: send again with to: "c2000000".')
    expect(r.calls).toEqual([])
  })

  it('sends to the session that took over from a handed-off one, and says so', async () => {
    const r = await send(PARENT, shortId(ARCHIVED))
    expect(r.calls[0]?.args[0]).toMatchObject({ to: HEIR })
    expect(r.text).toBe('Sent to "release notes" (f6000000) as h.m_1: it took over from e5000000 by handoff, so use f6000000 from now on. You are woken when it answers.')
  })

  it('passes the role words on as they are', async () => {
    for (const to of ['person', 'assistant', 'parent']) expect((await send(CHILD, to)).calls[0]?.args[0]).toMatchObject({ to })
  })

  it('does not reach the Assistant’s session by its id from a session: "assistant" is the way', async () => {
    const r = await send(PARENT, shortId(ASSISTANT))
    expect(r.isError).toBe(true)
    expect(r.calls).toEqual([])
  })
})

describe('mail to an archived session', () => {
  it('is refused, saying how to read it and what to do instead, wherever the mailbox finds it archived', async () => {
    const box = mailbox([])
    box.reply = () => Promise.reject(new MailRefused({ why: 'cannot_write', to: addressOf('5e0c91aa-0000-4000-8000-000000000000'), reason: 'gone' }))
    const r = await runTool(contextFor(PARENT, world(), { mail: box }), 'mail', { action: 'reply', args: { mailId: 'h.m_9', kind: 'answer', text: 'done' } })
    expect(r).toEqual({
      isError: true,
      text: 'Not sent: "worker" (5e0c91aa) is archived, and an archived session gets no mail. It can still be read with sessions(action="read", args={sessionId: "5e0c91aa"}).\nInstead: start a new session.',
    })
  })
})

describe('mail find', () => {
  it('reads only the mails it shows, and counts the rest', async () => {
    let read = 0
    const message = { ...MAIL, sender: addressOf(CHILD), body: 'x'.repeat(90), facts: {}, createdAt: Date.now() } as MailRow
    const all = Array.from({ length: 2000 }, () => () => (read++, { message, row: null, to: [], answer: false }))
    const ctx = contextFor(PARENT, world(), { mail: { ...mailbox([]), find: async () => all } })
    const lines = (await runTool(ctx, 'mail', { action: 'find', args: { words: 'x' } })).text.split('\n')
    const shown = lines.filter((l) => l.startsWith('- ')).length
    expect(shown).toBeGreaterThan(20)
    expect(read).toBe(shown + 1)
    expect(lines).toContain(`${2000 - shown} more: add words or since.`)
  })
})
