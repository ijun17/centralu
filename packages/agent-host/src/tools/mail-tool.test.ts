import { describe, expect, it } from 'vitest'
import { runTool } from './runner.js'
import { shortId } from './session-ref.js'
import { ARCHIVED, ASSISTANT, CHILD, PARENT, contextFor, ops, world, type Calls } from './tools.test-helpers.js'

/** Who a mail goes to (docs/agent-host/tool-profiles.md "Naming a session"): read before the mailbox is asked */

const send = (from: string, to: string) => {
  const calls: Calls = []
  const ctx = contextFor(from, world(), ops({ mail: async () => ({ text: 'Sent.' }) }, calls))
  return runTool(ctx, 'mail', { action: 'send', args: { to, text: 'hello' } }).then((r) => ({ ...r, calls }))
}

describe('mail send', () => {
  it('sends to a short id as the whole id', async () => {
    const r = await send(PARENT, shortId(CHILD))
    expect(r.text).toBe('Sent.')
    expect(r.calls[0]?.args[0]).toMatchObject({ action: 'send', to: CHILD })
  })

  it('sends nothing to a name, and lists the sessions it may mean', async () => {
    const r = await send(PARENT, 'fix tests')
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/^Not sent: a session is named by its id/)
    expect(r.text).toContain('Instead: send to one of them by its id.')
    expect(r.calls).toEqual([])
  })

  it('sends nothing to a handed-off session, and names the one that took over', async () => {
    const r = await send(PARENT, shortId(ARCHIVED))
    expect(r.text).toContain('send to the session that took over, "release notes" (f6000000)')
    expect(r.calls).toEqual([])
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
