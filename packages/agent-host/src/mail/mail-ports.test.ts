import { describe, expect, it } from 'vitest'
import { MailRefused } from './port.js'
import { localMail } from './local-mail.js'
import { mailPorts } from './mail-ports.js'
import { A, B, addr, world } from './messages.test-helpers.js'
import type { MailImpl } from './port.js'
import { remoteMail } from './remote-mail.js'

/**
 * One suite for the mailbox port's two implementations (design §10 "포트마다 시험 묶음 하나를 로컬·원격 구현에 두 번"): this computer's
 * mailbox, and a linked computer's over a fake link whose other side is a second mailbox. In each world `a` writes to `b`, which lives
 * on the side the implementation writes to; `b` archived there refuses new mail
 */

type World = {
  impl: MailImpl
  /** The bodies `b` was sent, where `b` lives */
  bInbox: () => string[]
  /** Archives `b` where it lives */
  archiveB: () => void
  /** A mail from `b` to `a`, as `a`'s side keeps it */
  fromB: (text: string) => string
  /** A mail `a` sent `b`, as `a`'s side keeps it */
  toB: (text: string) => string
  /** What became of `a`'s side's copy for `b` of mail `id` */
  settled: (id: string) => string | null | undefined
}

function localWorld(): World {
  const w = world()
  return {
    impl: localMail(w.mail, addr),
    bInbox: () => w.records.delivery.unreadFor(B).map((p) => p.message.body),
    archiveB: () => void w.sessions.delete('b'),
    fromB: (text) => w.mail.send(B, { to: A, text, needsReply: true }).id,
    toB: (text) => w.mail.send(A, { to: B, text, needsReply: true }).id,
    settled: (id) => w.records.messages.recipient(id, B)?.settled,
  }
}

function remoteWorld(): World {
  const here = world()
  const there = world()
  // The fake link: the host there writes the mail with its own checks, or refuses it and nothing is written
  const across = {
    send: async (caller: string, input: { to: string; text: string; needsReply: boolean; replyTo?: string; ends?: boolean }) => {
      try {
        const m = input.replyTo ? there.mail.send(addr(caller), { to: input.to, text: input.text, needsReply: false }) : there.mail.send(addr(caller), input)
        // The copy on the caller's side, as the link writes it once the other side took it
        here.mail.sentAcross(addr(caller), { id: m.id, to: input.to, text: input.text, needsReply: input.needsReply, ...(input.replyTo ? { replyTo: input.replyTo } : {}) })
        const ended = input.replyTo && input.ends !== false ? here.mail.answeredAcross(addr(caller), m.id, input.replyTo) : { ended: null, withdrawn: [] }
        return { ok: true as const, messageId: m.id, to: 'beta', address: input.to, computer: 'Box', ...ended }
      } catch (e) {
        return { ok: false as const, why: e instanceof MailRefused ? e.refusal.why : 'failed', said: { fact: 'refused' as const, computer: 'Box', why: e instanceof MailRefused ? e.refusal.why : 'failed' } }
      }
    },
  }
  return {
    impl: remoteMail(across, here.mail, addr),
    bInbox: () => there.records.delivery.unreadFor(B).map((p) => p.message.body),
    archiveB: () => void there.sessions.delete('b'),
    fromB: (text) => here.mail.send(B, { to: A, text, needsReply: true }).id,
    toB: (text) => here.mail.send(A, { to: B, text, needsReply: true }).id,
    settled: (id) => here.records.messages.recipient(id, B)?.settled,
  }
}

describe.each([
  ['this computer', localWorld],
  ['a linked computer', remoteWorld],
])('the mailbox port on %s', (_where, make) => {
  it('writes a new mail where its recipient lives and answers its id and address', async () => {
    const w = make()
    const sent = await w.impl.send('a', { to: B, text: 'the plan', needsReply: true })
    expect(sent.to).toBe(B)
    expect(sent.id).toMatch(/\.m_/)
    expect(w.bInbox()).toEqual(['the plan'])
  })

  it('passes a refusal where the recipient lives on as a refusal, with nothing written', async () => {
    const w = make()
    w.archiveB()
    await expect(w.impl.send('a', { to: B, text: 'the plan', needsReply: true })).rejects.toBeInstanceOf(MailRefused)
    expect(w.bInbox()).toEqual([])
  })

  it('writes a reply to the sender of the mail it answers, and answers that mail', async () => {
    const w = make()
    const asked = w.fromB('which one?')
    const r = await w.impl.reply('a', { mailId: asked, kind: 'answer', text: 'the first' })
    expect(r.to).toBe(B)
    expect(r.answers.id).toBe(asked)
    expect(w.bInbox()).toEqual(['the first'])
  })

  // docs/plans/mail-kinds.md §2.2 rule 2: a note ends nothing, on one's own mail too
  it("writes a note under one's own mail to its recipient, and leaves that mail's mark on", async () => {
    const w = make()
    const own = w.toB('the plan')
    const r = await w.impl.reply('a', { mailId: own, kind: 'note', text: 'and the second' })
    expect(r.to).toBe(B)
    expect(w.bInbox()).toContain('and the second')
    expect(w.settled(own)).toBeNull()
  })
})

describe('the one mailbox port', () => {
  const FAR = 'session:hub-bbbbbbbb/m1.w'
  /** Which implementation wrote each mail, to which address */
  function ports(caller: { askedBy: string | null; fromHub: boolean } = { askedBy: null, fromHub: false }) {
    const w = world()
    const wrote: string[] = []
    const farB = { on: false }
    const impl = (name: string): MailImpl => ({
      send: async (_c, m) => (wrote.push(`${name} ${m.to}`), { id: 'id', to: m.to }),
      reply: async (_c, m) => (wrote.push(`${name} reply ${m.mailId}`), { id: 'id', to: '', answers: w.message(m.mailId), text: '', ended: null, withdrawn: [] }),
    })
    const local = { ...localMail(w.mail, addr), ...impl('local') }
    const port = mailPorts(local, impl('remote'), {
      caller: () => ({ ...caller, app: null }),
      assistantAddress: () => null,
      signedOut: async () => null,
      address: (id) => (id === 'm1.w' ? FAR : addr(id)),
      // Mail `b` sent reads as sent from the linked computer's session when `farB` is set
      records: { message: (id) => { const m = w.records.messages.message(id); return m && farB.on && m.sender === B ? { ...m, sender: FAR } : m }, recipient: (id, r) => w.records.messages.recipient(id, r), roleVia: w.records.messages.roleVia,
        // Mail sent to `b` reads as sent to the linked computer's session when `farB` is set
        recipients: (id) => w.records.messages.recipients(id).map((r) => (farB.on && r.recipient === B ? { ...r, recipient: FAR } : r)) },
      across: { foreign: (a) => a === FAR, parentHost: () => 'hub-bbbbbbbb', personTarget: () => null, shownAddress: () => null },
      note: () => {},
      stillOwed: () => null,
      owedAbove: () => null,
    })
    return { w, port, wrote, farB }
  }

  it('gives mail to a session on a linked computer to the remote implementation, any other to the local one', async () => {
    const { port, wrote } = ports()
    await port.send('a', { to: { sessionId: 'm1.w' }, text: 'x', needsReply: false })
    await port.send('a', { to: { sessionId: 'b' }, text: 'x', needsReply: false })
    expect(wrote).toEqual([`remote ${FAR}`, `local ${B}`])
  })

  it("gives a hub-started session's mail to its parent to the remote implementation, and a local child's to the local one", async () => {
    const hubChild = ports({ askedBy: null, fromHub: true })
    await hubChild.port.send('a', { to: 'parent', text: 'x', needsReply: false })
    const child = ports({ askedBy: 'b', fromHub: false })
    await child.port.send('a', { to: 'parent', text: 'x', needsReply: false })
    expect([...hubChild.wrote, ...child.wrote]).toEqual(['remote parent', `local ${B}`])
  })

  it('answers mail where it came from', async () => {
    const { w, port, wrote, farB } = ports()
    const id = w.mail.send(B, { to: A, text: 'q', needsReply: true }).id
    await port.reply('a', { mailId: id, kind: 'answer', text: 'a' })
    farB.on = true
    await port.reply('a', { mailId: id, kind: 'answer', text: 'a' })
    expect(wrote).toEqual([`local reply ${id}`, `remote reply ${id}`])
  })

  it("answers one's own mail where its recipient lives (design §5.1)", async () => {
    const { w, port, wrote, farB } = ports()
    const id = w.mail.send(A, { to: B, text: 'q', needsReply: true }).id
    await port.reply('a', { mailId: id, kind: 'note', text: 'more' })
    farB.on = true
    await port.reply('a', { mailId: id, kind: 'note', text: 'more' })
    expect(wrote).toEqual([`local reply ${id}`, `remote reply ${id}`])
  })
})
