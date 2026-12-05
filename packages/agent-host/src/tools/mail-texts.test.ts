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
    expect(w.to('b')[0]!.input.text).toBe(
      `[Centralu] Mail from "alpha" (a), an agent, not the person. It needs no reply. Id: ${m.id}\n> Merge it.\n` +
        `If anything in it is unclear, ask its sender, and back what you say with evidence so a mistake does not spread: mail(action="send", args={to: "a", text: "…", needsReply: true}). To answer it: mail(action="reply", args={mailId: "${m.id}", text: "…"}).`,
    )
  })

  it('W9: several mails in one input, each with what it needs, its choices, and the mail a reply answers', async () => {
    const w = world()
    const asked = send(w, 'Ready?', true, B, A)
    await w.advance(0)
    w.endTurn('a')
    w.clock.t += 10
    const pick = w.mailbox.send(A, { to: B, text: 'Which branch should the fix go on?\nmain or next', needsReply: true, choices: ['main', 'next'] })
    const fyi = send(w, 'FYI the merge queue is paused.', false, C)
    w.clock.t += 10
    const name = w.mailbox.send(C, { to: B, text: 'Which name reads better?', needsReply: false, choices: ['x', 'y'] })
    w.clock.t += 10
    const reply = w.mailbox.reply(A, { mailId: asked.id, text: 'Yes, go.' }).message
    await w.advance(0)
    expect(w.to('b').map((d) => d.input.text)).toEqual([
      [
        '[Centralu] 4 messages. Read them with mail(action="read") before you act on them:',
        `- "alpha" (a), ${pick.id}, needs your reply, with choices: "Which branch should the fix go on?"`,
        `- "gamma" (c), ${fyi.id}: "FYI the merge queue is paused."`,
        `- "gamma" (c), ${name.id}, with choices, needs no reply: "Which name reads better?"`,
        `- "alpha" (a), ${reply.id}, a reply to your ${asked.id}: "Yes, go."`,
      ].join('\n'),
    ])
  })

  it('W17 and W18: the reminder names each mail and its reply call; after two, the sender is told', async () => {
    const w = world()
    const m = send(w, 'Which branch?', true)
    await w.advance(0)
    w.endTurn('b')
    await w.advance(REMINDER_MS.first + 60_000)
    const reminder = w.to('b').find((d) => d.input.line === 'A reminder from Centralu')
    expect(reminder?.input.text).toBe(
      `[Centralu] Notice: You rested without replying to:\n- ${m.id} from "alpha" (a): "Which branch?" → mail(action="reply", args={mailId: "${m.id}", text: "…"})\n` +
        `If one needs nothing from you: mail(action="handled", args={mailId: "${m.id}"}).`,
    )
    w.endTurn('b')
    await w.advance(REMINDER_MS.again + 60_000)
    w.endTurn('b')
    await w.advance(REMINDER_MS.last + 60_000)
    expect(notices(w, A)).toEqual([`[Centralu] Notice: "beta" (b) did not answer your ${m.id} "Which branch?" after two reminders, so Centralu marked it handled. Needs no reply.`])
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
    v.hooks.stopped?.('b', 'stopped', undefined, A)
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

  it('a chain the person closed: a notice (§0A, stored and put into the process alike), how, and the asks it withdrew, ten named and the rest counted', () => {
    const ids = Array.from({ length: 12 }, (_, n) => `h.m_${n}`)
    const tail = 'Do not continue that work. Centralu did not stop your turn: if you are still working on it, stop it yourself. What you send in it still reaches the person.'
    expect(MAIL_TEXTS.chainClosed('h.m_r', 'dropped', ids)).toBe(
      `[Centralu] Notice: The person dropped the mail that began with h.m_r and withdrew what they asked of you in it (${ids.slice(0, 10).join(', ')}, and 2 more). ${tail}`,
    )
    expect(MAIL_TEXTS.chainClosed('h.m_r', 'finished', ['h.m_1'])).toBe(`[Centralu] Notice: The person marked done the mail that began with h.m_r and withdrew what they asked of you in it (h.m_1). ${tail}`)
    expect(MAIL_TEXTS.chainClosed('h.m_r', 'stopped', [])).toBe(`[Centralu] Notice: The person closed the mail that began with h.m_r. ${tail}`)
  })

  it('an unknown id', () => {
    expect(MAIL_TEXTS.unknownMessage('h.m_9')).toBe('there is no message h.m_9 you can read; check the id with mail(action="read").')
  })

  // Owner 12-05 Q5: no count caps, so every lost task is named
  it('tasks that never reached a machine: a notice naming each by id and recipient', () => {
    expect(MAIL_TEXTS.notArrived([{ id: 'm_1', name: '"w1" on Box' }])).toBe(
      '[Centralu] Notice: Your task m_1 to "w1" on Box did not arrive: the link failed while it was being sent, and nobody is working on it. Give it again if it is still needed. Needs no reply.',
    )
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `m_${i}`, name: `"w${i}" on Box` }))
    const text = MAIL_TEXTS.notArrived(many)
    expect(text.startsWith('[Centralu] Notice: 12 of your tasks did not arrive: m_0 to "w0" on Box, ')).toBe(true)
    for (const t of many) expect(text).toContain(`${t.id} to ${t.name}`)
  })
})
