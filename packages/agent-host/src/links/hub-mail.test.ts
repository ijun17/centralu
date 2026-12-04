import { afterEach, describe, expect, it } from 'vitest'
import { runCleanups } from './links-world.test-helpers.js'
import { hubHost, machineHost } from './reverse-link.test-helpers.js'
import type { RemoteAgent } from '../sessions/remote-agents.js'
import { sessionAddress } from '../mail/address.js'
import { BODY_CHARS } from '../mail/mailbox.js'
import { eventually } from '../../../../tooling/test-timing.js'

/**
 * The hub's side of `hub.mail` (#2067 item 1, docs/plans/linked-mail.md §3): a session the hub started on a linked
 * machine mails the session here that started it. The machine's call is made by hand on the hub's own connection, as
 * the reverse-asks tests make theirs; the machine's side is linked-mail.test.ts.
 */

afterEach(runCleanups)

const child = (sessionId: string, callerId = 'h1'): RemoteAgent => ({ sessionId: `m1.${sessionId}`, callerId, machineId: 'm1', machine: 'Remote box', name: sessionId, tool: 'claude', project: 'remote-project', startedAt: 1 })

/** A machine and a hub that started `c1` there, linked; the hub's switch for asks stays off. `held`: the machine's answers to the hub's offers wait for it */
async function rig(mail: true | 'before' = true, held?: Promise<void>) {
  const machine = await machineHost()
  if (held) machine.holdOffer(held)
  const hub = await hubHost(machine.port, { mail, children: [child('c1')] })
  await eventually(() => hub.machine().status === 'connected')
  const client = [...(machine.server as unknown as { byClient: Map<number, unknown> }).byClient.keys()][0]!
  const call = (params: unknown) => machine.server.call(client, 'hub.mail', params)
  /** A session's address on the hub (its mail's own id) */
  const addressOf = (id: string) => sessionAddress(hub.id, id)
  return { machine, hub, call, addressOf }
}

describe('the hub takes mail from a session it started on a linked machine (#2067 item 1)', () => {
  it('writes it from that session to the one that started it, whatever the asks switch says', async () => {
    const { hub, call, addressOf } = await rig()
    expect(hub.machine().asks).toEqual({ on: false, note: null })
    const r = (await call({ sessionId: 'c1', text: 'the build is green', urgent: true })) as { ok: true; messageId: string; to: string }
    // With the parent's address, which the machine keeps its copy under (#2067 item 2)
    expect(r).toEqual({ ok: true, messageId: expect.any(String), to: 'h1', address: addressOf('h1') })
    expect(hub.store.mailbox.message(r.messageId)).toMatchObject({ sender: addressOf('m1.c1'), body: 'the build is green', needsReply: true })
    expect(hub.store.mailbox.recipient(r.messageId, addressOf('h1'))).toBeTruthy()
    // The parent reads it from the child by its name on its machine
    expect(hub.mail!.mailbox.labelOf(addressOf('m1.c1'))).toBe('c1 on Remote box')
    expect(await call({ sessionId: 'c1', text: 'fyi', needsReply: false })).toMatchObject({ ok: true })
  })

  it('honours needsReply now that a reply reaches the machine, and the notice of a parent that went is never left to deliver here', async () => {
    const { hub, call, addressOf } = await rig()
    // A reply and the "no longer watched" notice reach the child on its machine (#2067 item 2): the question stays one
    const r = (await call({ sessionId: 'c1', text: 'which branch?', needsReply: true })) as { ok: true; messageId: string }
    expect(hub.store.mailbox.message(r.messageId)).toMatchObject({ needsReply: true })
    hub.mail!.mailbox.stopped(addressOf('h1'), { why: 'archived' })
    // The notice to the child is passed on (this machine takes no mail, so it is dropped and said in the log), never delivered here
    await eventually(() => hub.store.mailbox.feedOf(addressOf('m1.c1'), { limit: 10 }).some((m) => m.sender === 'centralu'))
    await eventually(() => !hub.store.mailbox.dueRecipients().includes(addressOf('m1.c1')))
  })

  it("passes the notice of a parent that went, sent before the machine answered this connection's offer, again on its answer: one that takes no mail drops it", async () => {
    let release = () => {}
    const { hub, call, addressOf } = await rig(true, new Promise<void>((resolve) => (release = resolve)))
    expect(await call({ sessionId: 'c1', text: 'which branch?', needsReply: true })).toMatchObject({ ok: true })
    const link = hub.links.get('m1')!
    expect(link.takesTasks).toBeUndefined()
    // The machine refuses the notice (no hub offered on this connection yet); its answer, that it takes no mail, comes after the refusal is heard
    const call0 = link.call.bind(link)
    let refused = () => {}
    const heard = new Promise<void>((resolve) => (refused = resolve))
    link.call = (method, params, timeoutMs) => {
      const p = call0(method, params, timeoutMs)
      if (method === 'host.mail') void p.catch(() => {}).finally(refused)
      return p
    }
    hub.mail!.mailbox.stopped(addressOf('h1'), { why: 'archived' })
    await heard
    expect(hub.store.mailbox.dueRecipients()).toContain(addressOf('m1.c1'))
    release()
    await eventually(() => link.takesTasks === false)
    await eventually(() => !hub.store.mailbox.dueRecipients().includes(addressOf('m1.c1')))
  })

  it("passes that notice again when the machine's answer came while the send before it was still out", async () => {
    let release = () => {}
    const { hub, call, addressOf } = await rig(true, new Promise<void>((resolve) => (release = resolve)))
    expect(await call({ sessionId: 'c1', text: 'which branch?', needsReply: true })).toMatchObject({ ok: true })
    const link = hub.links.get('m1')!
    // The refusal of the first send is held until the notice was asked to go again after the answer (`pass`, while that send is out)
    const across = hub.mail!.across as unknown as { pass(m: unknown): Promise<void> }
    let askedAgain = () => {}
    const after = new Promise<void>((resolve) => (askedAgain = resolve))
    const pass0 = across.pass.bind(across)
    across.pass = (m) => {
      const p = pass0(m)
      if (link.takesTasks !== undefined) askedAgain()
      return p
    }
    const call0 = link.call.bind(link)
    let sent = () => {}
    const out = new Promise<void>((resolve) => (sent = resolve))
    link.call = (method, params, timeoutMs) => {
      if (method !== 'host.mail') return call0(method, params, timeoutMs)
      sent()
      return call0(method, params, timeoutMs).finally(() => after)
    }
    hub.mail!.mailbox.stopped(addressOf('h1'), { why: 'archived' })
    await out
    release()
    await eventually(() => !hub.store.mailbox.dueRecipients().includes(addressOf('m1.c1')))
  })

  it('answers not_yours for a session it did not start there, and writes nothing', async () => {
    const { hub, call, addressOf } = await rig()
    // `m1.c1` is the child's id here: the machine names its own session, and the hub qualifies it with the link's machine
    for (const sessionId of ['c2', 'm1.c1']) {
      expect(await call({ sessionId, text: 'hello' })).toEqual({ ok: false, why: 'not_yours', text: 'Hub mac did not start this session.' })
    }
    expect(hub.store.mailbox.feedOf(addressOf('h1'), { limit: 10 })).toEqual([])
  })

  it('answers its own refusal with the reason and words, and writes nothing more', async () => {
    const { hub, call, addressOf } = await rig()
    expect(await call({ sessionId: 'c1', text: 'once' })).toMatchObject({ ok: true })
    expect(await call({ sessionId: 'c1', text: 'x'.repeat(BODY_CHARS + 1) })).toEqual({ ok: false, why: 'too_long', text: 'Hub mac refused the message (too_long), so nothing was written.' })
    expect(hub.store.mailbox.postsSince(addressOf('m1.c1'), 0)).toBe(1)
    await expect(call({ sessionId: 'c1' })).rejects.toThrow('Not a call this computer reads')
  })

  it('a hub from before it has no such call', async () => {
    const { call } = await rig('before')
    await expect(call({ sessionId: 'c1', text: 'hello' })).rejects.toThrow('Unknown method: hub.mail')
  })
})
