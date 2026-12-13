import { afterEach, describe, expect, it } from 'vitest'
import { runCleanups } from './links-world.test-helpers.js'
import { hubHost, machineHost, C1, C2, H1, remoteChild } from './reverse-link.test-helpers.js'
import { sessionAddress } from '../kernel/address.js'
import { BODY_CHARS } from '../mail/mail.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'

afterEach(runCleanups)


async function rig(mail: true | 'before' = true, held?: Promise<void>) {
  const machine = await machineHost({ sessions: ['w1', 'c1'] })
  if (held) machine.holdOffer(held)
  const hub = await hubHost(machine.port, { mail, children: [remoteChild('c1')] })
  await eventually(() => hub.machine().status === 'connected')
  const client = [...(machine.server as unknown as { byClient: Map<number, unknown> }).byClient.keys()][0]!
  const call = (params: unknown) => machine.server.call(client, 'hub.mail', params)
  const addressOf = (id: string) => sessionAddress(hub.id, id)
  return { machine, hub, call, addressOf }
}

describe('the hub takes mail from a session it started on a linked machine (#2067 item 1)', () => {
  it('writes it from that session to the one that started it, whatever the asks switch says', async () => {
    const { hub, call, addressOf } = await rig()
    const r = (await call({ sessionId: C1, text: 'the build is green', urgent: true })) as { ok: true; messageId: string; to: string }
    expect(r).toEqual({ ok: true, messageId: expect.any(String), to: 'h1', address: addressOf(H1) })
    expect(hub.store.mailbox.messages.message(r.messageId)).toMatchObject({ sender: addressOf(`m1.${C1}`), body: 'the build is green', needsReply: true })
    expect(hub.store.mailbox.messages.recipient(r.messageId, addressOf(H1))).toBeTruthy()
    expect(hub.mail!.mailbox.labelOf(addressOf(`m1.${C1}`))).toBe('c1 on Remote box')
    expect(await call({ sessionId: C1, text: 'fyi', needsReply: false })).toMatchObject({ ok: true })
  })

  it('honours needsReply now that a reply reaches the machine, and the notice of a parent that went is never left to deliver here', async () => {
    const { hub, call, addressOf } = await rig()
    const r = (await call({ sessionId: C1, text: 'which branch?', needsReply: true })) as { ok: true; messageId: string }
    expect(hub.store.mailbox.messages.message(r.messageId)).toMatchObject({ needsReply: true })
    hub.mail!.mailbox.owed.stopped(addressOf(H1), { why: 'archived' })
    await eventually(() => hub.store.mailbox.messages.feedOf(addressOf(`m1.${C1}`), { limit: 10 }).some((m) => m.sender === 'centralu'))
    await eventually(() => !hub.store.mailbox.delivery.dueRecipients().includes(addressOf(`m1.${C1}`)))
  })

  it("refuses a send before the machine answered this connection's offer, keeps a parent's notice owed as for a down link, then drops it when it takes no mail", async () => {
    let release = () => {}
    const { hub, call, addressOf } = await rig(true, new Promise<void>((resolve) => (release = resolve)))
    expect(await call({ sessionId: C1, text: 'which branch?', needsReply: true })).toMatchObject({ ok: true })
    const link = hub.links.get('m1')!
    expect(link.takesMail).toBeUndefined()
    const methods: string[] = []
    const call0 = link.call.bind(link)
    link.call = (method, params, timeoutMs) => (methods.push(method), call0(method, params, timeoutMs))
    hub.mail!.mailbox.owed.stopped(addressOf(H1), { why: 'archived' })
    await eventually(() => hub.store.mailbox.messages.feedOf(addressOf(`m1.${C1}`), { limit: 10 }).some((m) => m.sender === 'centralu'))
    await hub.mail!.across.sync()
    expect(hub.store.mailbox.delivery.dueRecipients()).toContain(addressOf(`m1.${C1}`))
    expect(await hub.mail!.across.send(H1, { to: addressOf(`m1.${C1}`), text: 'early', needsReply: false })).toMatchObject({ ok: false, why: 'link_down', said: { fact: 'away' } })
    release()
    await eventually(() => link.takesMail === false)
    await eventually(() => !hub.store.mailbox.delivery.dueRecipients().includes(addressOf(`m1.${C1}`)))
    expect(methods).not.toContain('host.mail')
  })

  it('answers not_yours for a session it did not start there, and writes nothing', async () => {
    const { hub, call, addressOf } = await rig()
    for (const sessionId of [C2, `m1.${C1}`]) {
      expect(await call({ sessionId, text: 'hello' })).toEqual({ ok: false, why: 'not_yours', text: 'Hub mac did not start this session.' })
    }
    expect(hub.store.mailbox.messages.feedOf(addressOf(H1), { limit: 10 })).toEqual([])
  })

  it('answers its own refusal with the reason and words, and writes nothing more', async () => {
    const { hub, call, addressOf } = await rig()
    expect(await call({ sessionId: C1, text: 'once' })).toMatchObject({ ok: true })
    expect(await call({ sessionId: C1, text: 'x'.repeat(BODY_CHARS + 1) })).toEqual({ ok: false, why: 'too_long', text: 'Hub mac refused the message (too_long), so nothing was written.' })
    expect(hub.store.mailbox.messages.feedOf(addressOf(`m1.${C1}`), { limit: 10 }).filter((m) => m.sender === addressOf(`m1.${C1}`))).toHaveLength(1)
    await expect(call({ sessionId: C1 })).rejects.toThrow('Not a call this computer reads')
  })

  it('a hub from before it has no such call', async () => {
    const { call } = await rig('before')
    await expect(call({ sessionId: C1, text: 'hello' })).rejects.toThrow('Unknown method: hub.mail')
  })
})
