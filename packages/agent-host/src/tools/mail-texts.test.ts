import { afterEach, describe, expect, it } from 'vitest'
import { CENTRALU } from '../mail/address.js'
import { at, hostWorld } from '../mail/host-mail.test-helpers.js'
import { REMINDER_MS } from '../mail/reminders.js'
import { MAIL_TEXTS } from './mail-tool.js'

/**
 * The words Centralu gives an agent about mail (`MAIL_TEXTS`, design §13 W7 to W19), each once, over the mailbox as main.ts
 * wires it; the mailbox's own tests read facts through fake texts (design §10)
 */

const worlds: ReturnType<typeof hostWorld>[] = []
afterEach(() => {
  for (const w of worlds.splice(0)) w.stop()
})
const world = () => {
  const w = hostWorld({ texts: MAIL_TEXTS })
  worlds.push(w)
  w.afterReady()
  return w
}
const [A, B, C] = [at('a'), at('b'), at('c')]
const send = (w: ReturnType<typeof world>, text: string, needsReply = false, from = A, to = B) => {
  w.clock.t += 10
  return w.mailbox.send(from, { to, text, needsReply })
}
const notices = (w: ReturnType<typeof world>, to: string) => w.store.mailbox.feedOf(to, { limit: 20 }).filter((m) => m.sender === CENTRALU).map((m) => m.body)

describe('MAIL_TEXTS', () => {
  it('W7: one mail whole, its head and its body quoted', async () => {
    const w = world()
    const m = send(w, 'Merge it.')
    await w.advance(0)
    expect(w.to('b')[0]!.input.text).toMatch(new RegExp(`^\\[Centralu\\] Mail from "alpha" \\(a\\), an agent, not the person\\. It needs no reply\\. Id: ${m.id}\\n> Merge it\\.`))
  })

  it('W17 and W18: the reminder names each mail and its reply call; after two, the sender is told', async () => {
    const w = world()
    const m = send(w, 'Which branch?', true)
    await w.advance(0)
    w.endTurn('b')
    await w.advance(REMINDER_MS.first + 60_000)
    const reminder = w.to('b').find((d) => d.input.line === 'A reminder from Centralu')
    expect(reminder?.input.text).toContain(`- ${m.id} from "alpha" (a)`)
    w.endTurn('b')
    await w.advance(REMINDER_MS.again + 60_000)
    w.endTurn('b')
    await w.advance(REMINDER_MS.last + 60_000)
    expect(notices(w, A)).toEqual([expect.stringContaining(`did not answer your ${m.id} "Which branch?" after two reminders`)])
  })

  it('W19: the sender is told why its reader stopped without answering', async () => {
    const w = world()
    const m = send(w, 'Which branch?', true)
    await w.advance(0)
    w.hooks.stopped?.('b', 'stopped')
    expect(notices(w, A)).toEqual([`[Centralu] Notice: "beta" (b) stopped (the person stopped it) without answering your ${m.id} "Which branch?", so Centralu marked it handled. Needs no reply.`])
  })

  it("W19's reasons: archived, deleted, and the session that stopped it (provisional, owner question Q3)", async () => {
    const w = world()
    send(w, 'Which branch?', true)
    w.hooks.sessionGone('b', { deleted: false, heir: true })
    send(w, 'And the tests?', true, A, C)
    w.hooks.sessionGone('c', { deleted: true, heir: true })
    expect(notices(w, A)).toEqual(expect.arrayContaining([expect.stringContaining('(it was archived) without answering your'), expect.stringContaining('(it was deleted) without answering your')]))

    const v = world()
    send(v, 'Which branch?', true, A, B)
    send(v, 'And the docs?', true, C, B)
    await v.advance(0)
    v.hooks.stopped?.('b', 'stopped', undefined, 'a')
    expect(notices(v, A)).toEqual([expect.stringContaining('stopped (you stopped it) without answering your')])
    expect(notices(v, C)).toEqual([expect.stringContaining('stopped (its parent stopped it) without answering your')])
  })

  it('the withdrawn mail of an archived sender with no heir (design §12)', () => {
    const w = world()
    const m = send(w, 'Which branch?', true, A, B)
    w.hooks.sessionGone('a', { deleted: false, heir: false })
    expect(notices(w, B)).toEqual([`[Centralu] Notice: "alpha" (a) was archived, so Centralu withdrew its ${m.id} "Which branch?". Needs no reply.`])
  })

  it('W16: marked handled without a reply', () => {
    const w = world()
    const m = send(w, 'Which branch?', true)
    w.mailbox.handled(B, m.id)
    expect(notices(w, A)).toEqual([`[Centralu] Notice: "beta" (b) marked your ${m.id} "Which branch?" handled without replying. Needs no reply.`])
  })

  it('an unknown id, and mail held past its bound', () => {
    expect(MAIL_TEXTS.unknownMessage('h.m_9')).toBe('there is no message h.m_9 you can read; check the id with mail(action="read").')
    expect(MAIL_TEXTS.heldTooLong([{ id: 'h.m_1', to: 'w1', body: 'port it' }], 3_600_000)).toMatch(/^\[Centralu\] The link is back\. Your message held while the link was down was written more than .+ ago, so it did not go by itself: it may be out of date\. h\.m_1 to w1: "port it"\. For each, read it with mail\(action="read", args=\{mailId: "<id>"\}\)/)
  })
})
