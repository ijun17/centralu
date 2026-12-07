import { describe, expect, it } from 'vitest'
import { Router } from './router.js'
import { FakeMachine, rig } from './router.test-helpers.js'
import { ROUTES } from '../rpc.js'

/** A linked machine's mail opened from the hub (#2268, docs/plans/linked-mail.md §11): read on that machine, in the hub's terms */

const HUB = 'hub-aaaa1111'
const OWN1 = 'hub-bbbb2222'
const OWN2 = 'hub-cccc3333'
const id = (host: string, n: string) => `${host}.m_01JABCDEFGHJKMNPQRSTVWXY${n}`
const at = (host: string, sessionId: string, name: string | null = null) => ({ address: `session:${host}/${sessionId}`, kind: 'session', sessionId, name, state: null })

/** The router's rig, each machine having answered the hub's offer with its id in mail */
function linked() {
  const r = rig()
  r.m1.q.mail = { hub: HUB, own: OWN1, computer: () => r.m1.name }
  r.m2.q.mail = { hub: HUB, own: OWN2, computer: () => r.m2.name }
  return r
}

describe("a linked machine's mail, opened from the hub (#2268)", () => {
  const opened = (mail: string, sender: unknown) => ({ mail: { id: mail, sender, to: sender, body: 'Translate the guide' }, answers: null, replies: [] })

  it('is read on that machine and comes back in the hub’s terms', async () => {
    const { router, local, m1 } = linked()
    const mail = id(OWN1, '07')
    m1.answers['mail.read'] = opened(mail, at(OWN1, 'w1', 'Docs'))
    const r = await router.handle('mail.read', { id: `m1.${mail}` })
    expect(m1.calls).toEqual([{ method: 'mail.read', params: { id: mail } }])
    expect(local).toEqual([])
    expect(r).toEqual(opened(mail, at(HUB, 'm1.w1', 'Docs on Machine m1')))
  })

  it("stays on the hub for the hub's own mail, whose id starts with the hub's host id, shaped as a machine id, even with such a machine linked", async () => {
    const local: unknown[] = []
    const shaped = new FakeMachine(HUB, 1)
    const router = new Router({ routes: ROUTES, local: async (method, params) => (local.push({ method, params }), { ok: true }), machines: () => [shaped] })
    const own = id(HUB, '08')
    await router.handle('mail.read', { id: own })
    expect(local).toEqual([{ method: 'mail.read', params: { id: own } }])
    expect(shaped.calls).toEqual([])
    // The same prefix before another host's id is that machine's mail
    await router.handle('mail.read', { id: `${HUB}.${id(OWN1, '09')}` })
    expect(shaped.calls).toEqual([{ method: 'mail.read', params: { id: id(OWN1, '09') } }])
  })
})
