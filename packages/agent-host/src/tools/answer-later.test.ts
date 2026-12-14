import { afterEach, describe, expect, it } from 'vitest'
import { at, hostWorld, REMINDER_MS } from '../mail/mail.test-helpers.js'
import { MAIL_TEXTS } from './mail-texts.js'

const A = 'a1111111-0000-4000-8000-000000000001'
const B = 'b2222222-0000-4000-8000-000000000002'
const worlds: ReturnType<typeof hostWorld>[] = []
afterEach(() => {
  for (const w of worlds.splice(0)) w.stop()
})

function world() {
  const w = hostWorld({ texts: MAIL_TEXTS, extra: { [A]: { name: 'orch', projectId: 'p1' }, [B]: { name: 'worker', projectId: 'p1' } } })
  worlds.push(w)
  w.afterReady()
  return w
}

const idOf = (text: string) => / as (\S+?)[.:,](?: |$)/.exec(text)?.[1] ?? ''
const clock = (at: number) => new Date(at).toTimeString().slice(0, 5)
const reminders = (w: ReturnType<typeof world>) => w.to(B).filter((d) => d.input.line === 'A reminder from Centralu')

describe('an ask its reader marks to answer later (#2896)', () => {
  it('says so to both sides, is not reminded or marked handled until then, and is reminded once after', async () => {
    const w = world()
    const ask = idOf((await w.tool(A, 'send', { to: B, text: 'Run the WebKit suite', kind: 'ask' })).text)
    await w.advance(0)
    const by = clock(w.clock.t + 120 * 60_000)
    const later = await w.tool(B, 'reply', { mailId: ask, kind: 'note', text: 'Queued behind a long run', later: 120 })
    expect(later.text).toBe(`Sent to "orch" (${A.slice(0, 8)}) as ${idOf(later.text)}: ${ask} will be answered later, by about ${by}; no reminder until then.`)
    await w.advance(0)
    expect(w.to(A).at(-1)?.input.text).toContain(`Answers later, by about ${by}.`)
    expect((await w.tool(A, 'read', { mailId: ask })).text).toContain(`which answers later by about ${by}.`)
    w.endTurn(B)
    await w.advance(110 * 60_000)
    expect(reminders(w)).toEqual([])
    expect(w.row(ask, at(B))?.settled).toBeNull()
    await w.advance(10 * 60_000 + REMINDER_MS.again + 60_000)
    expect(reminders(w)).toHaveLength(1)
    expect(reminders(w)[0]?.input.text).toContain(`(you expected to answer by ${by})`)
  })

  it('is refused with another kind than note, and when nothing at that mail waits for an answer', async () => {
    const w = world()
    const ask = idOf((await w.tool(A, 'send', { to: B, text: 'Run the WebKit suite', kind: 'ask' })).text)
    expect(await w.tool(B, 'reply', { mailId: ask, kind: 'ask', text: 'Which one?', later: 30 })).toEqual({ isError: true, text: 'Not sent: later goes with kind "note".' })
    const note = idOf((await w.tool(A, 'send', { to: B, text: 'FYI', kind: 'note' })).text)
    expect(await w.tool(B, 'reply', { mailId: note, kind: 'note', text: 'ok', later: 30 })).toEqual({ isError: true, text: `Not sent: later needs an ask you owe; nothing at ${note} waits for your answer.` })
  })

  it('gives an ask reminded twice one more reminder after the time, not a handled with no reminder', async () => {
    const w = world()
    const ask = idOf((await w.tool(A, 'send', { to: B, text: 'Run the WebKit suite', kind: 'ask' })).text)
    await w.advance(0)
    w.endTurn(B)
    await w.advance(REMINDER_MS.first + 60_000)
    w.endTurn(B)
    await w.advance(REMINDER_MS.again + 60_000)
    w.endTurn(B)
    expect(reminders(w)).toHaveLength(2)
    await w.tool(B, 'reply', { mailId: ask, kind: 'note', text: 'Queued', later: 30 })
    await w.advance(30 * 60_000 + REMINDER_MS.again + 60_000)
    expect(reminders(w)).toHaveLength(3)
    expect(w.row(ask, at(B))?.settled).toBeNull()
  })

  it('takes the newest mark, also when it moves the time earlier', async () => {
    const w = world()
    const ask = idOf((await w.tool(A, 'send', { to: B, text: 'Run the WebKit suite', kind: 'ask' })).text)
    await w.advance(0)
    await w.tool(B, 'reply', { mailId: ask, kind: 'note', text: 'Tonight', later: 600 })
    w.clock.t += 1
    await w.tool(B, 'reply', { mailId: ask, kind: 'note', text: 'Sooner', later: 10 })
    w.endTurn(B)
    await w.advance(10 * 60_000 + REMINDER_MS.again + 60_000)
    expect(reminders(w)).toHaveLength(1)
  })
})
