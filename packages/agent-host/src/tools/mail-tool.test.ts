import { describe, expect, it } from 'vitest'
import type { MailOps } from '../mail/session-mail.js'
import { runTool } from './runner.js'
import { shortId } from '../session-ref.js'
import { ARCHIVED, ASSISTANT, CHILD, HEIR, PARENT, contextFor, ops, world, type Calls } from './tools.test-helpers.js'

/** Who a mail goes to (docs/agent-host/tool-profiles.md "Naming a session"): read before the mailbox is asked */

const addressOf = (id: string) => `session:h/${id}`

function mailbox(calls: Calls): MailOps {
  return {
    me: addressOf(PARENT),
    assistant: false,
    party: (a) => ({ name: a.endsWith(HEIR) ? 'release notes' : 'worker', id: a.slice(-36, -28) }),
    projectName: (id) => id,
    send: async (input) => {
      calls.push({ name: 'send', args: [input] })
      return { id: 'h.m_1', to: addressOf(input.to) }
    },
    reply: () => Promise.reject(new Error('not here')),
    handled: () => {
      throw new Error('not here')
    },
    read: () => {
      throw new Error('not here')
    },
    unread: () => [],
    find: () => [],
  }
}

const send = (from: string, to: string, more: Record<string, unknown> = {}) => {
  const calls: Calls = []
  const ctx = contextFor(from, world(), ops({ mailbox: () => mailbox(calls) }, []))
  return runTool(ctx, 'mail', { action: 'send', args: { to, text: 'hello', needsReply: true, ...more } }).then((r) => ({ ...r, calls }))
}

describe('mail send', () => {
  it('sends to a short id as the whole id, and says it wakes the sender on the answer', async () => {
    const r = await send(PARENT, shortId(CHILD))
    expect(r.text).toBe('Sent to "worker" (c2000000) as h.m_1. You are woken when it answers; meanwhile do other work or end your turn.')
    expect(r.calls[0]?.args[0]).toMatchObject({ to: CHILD, needsReply: true })
  })

  it('says mail that needs no reply needs none', async () => {
    expect((await send(PARENT, shortId(CHILD), { needsReply: false })).text).toMatch(/as h\.m_1\. It needs no reply\.$/)
  })

  it('takes no send without needsReply: the call is answered with the action\'s help', async () => {
    const calls: Calls = []
    const ctx = contextFor(PARENT, world(), ops({ mailbox: () => mailbox(calls) }, []))
    const r = await runTool(ctx, 'mail', { action: 'send', args: { to: shortId(CHILD), text: 'hello' } })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('needsReply')
    expect(calls).toEqual([])
  })

  it('sends nothing to a name, and lists the sessions it may mean', async () => {
    const r = await send(PARENT, 'fix tests')
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/^Not sent: a session is named by its id/)
    expect(r.text).toContain('Instead: send to one of them by its id.')
    expect(r.calls).toEqual([])
  })

  it('sends to the session that took over from a handed-off one, and says so', async () => {
    const r = await send(PARENT, shortId(ARCHIVED))
    expect(r.calls[0]?.args[0]).toMatchObject({ to: HEIR })
    expect(r.text).toContain('was handed off: the mail went to the session that took over, "release notes" (f6000000).')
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
