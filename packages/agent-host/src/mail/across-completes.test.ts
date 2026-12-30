import { describe, expect, it } from 'vitest'
import { completes } from './shown-ids.js'
import { MailAcross, NOTHING_KEPT } from './mail.test-helpers.js'
import { sessionAddress } from '../kernel/address.js'
import type { AcrossPeers } from './across-core.js'

const HUB = 'hub-00000001'
const HERE = 'hub-0000000f'
const FULL = '68310000-0000-4000-8000-000000000000'
const at = (host: string, id: string) => `session:${host}/${id}`

describe('completes: an answered address is the session the sender named (#2703)', () => {
  it.each([
    ['a short id, completed', at(HUB, '68310000'), at(HUB, FULL), true],
    ['a short id in capitals, completed as resolve reads it', at(HUB, '6831000A'), at(HUB, '6831000a-0000-4000-8000-000000000000'), true],
    ["a machine's short id, completed under the same machine", at(HUB, 'm2.68310000'), at(HUB, `m2.${FULL}`), true],
    ["a bare short id, completed on the machine the hub found it on (#2898)", at(HUB, '68310000'), at(HUB, `m2.${FULL}`), true],
    ['the same address', at(HUB, 'person'), at(HUB, 'person'), true],
    ['a full id in capitals, answered in small letters', at(HUB, FULL.toUpperCase()), at(HUB, FULL), true],
    ['the person, made another session', at(HUB, 'person'), at(HUB, 'person-x'), false],
    ["a hub session, made a machine's", at(HUB, '68310000'), at(HUB, `68310000.${FULL}`), false],
    ['a full id, extended', at(HUB, FULL), at(HUB, `${FULL}-evil`), false],
    ['another machine', at(HUB, 'm2.68310000'), at(HUB, `m3.${FULL}`), false],
    ['another host', at(HUB, '68310000'), at('hub-00000002', FULL), false],
    ['another id', at(HUB, '68310000'), at(HUB, `77310000-0000-4000-8000-000000000000`), false],
    ['part of an id that is no short id', at(HUB, '6831'), at(HUB, FULL), false],
  ])('%s: %s', (_case, named, full, same) => {
    expect(completes(named, full)).toBe(same)
  })
})

describe('an answer a peer crafted never fails the send nor moves the copy (#2703)', () => {
  function host(peers: (call: (method: string, params: unknown) => Promise<unknown>) => AcrossPeers) {
    const kept: string[] = []
    const a = new MailAcross({
      hostId: HERE,
      mailbox: { sessionAddress: (id: string) => sessionAddress(HERE, id), mintId: () => `${HERE}.m_01JX0000000000000000000000`, sentAcross: (_from: string, m: { to: string }) => kept.push(m.to) } as never,
      records: { messages: { message: () => undefined } } as never,
      reach: { labelOf: () => 'w1', projectOf: () => null, untrusted: () => false, projectLabel: (p) => p, mayWrite: () => null, isAssistant: () => false, gone: () => false, shownId: (x) => x },
      settings: NOTHING_KEPT,
      signedOut: async () => null,
      soon: () => {},
    })
    const answer = { address: '' }
    a.linkUp(peers(async () => ({ ok: true, messageId: `${HUB}.m_01JX0000000000000000000001`, to: 'w2', address: answer.address })))
    return { a, kept, answer }
  }

  it("on a hub, a machine's address too long to be one of its sessions here", async () => {
    const { a, kept, answer } = host((call) => ({ selfName: () => 'Hub', machine: (id) => ({ id, name: 'Box', reachable: true, mail: true, call }) }))
    const named = at(HERE, 'm1.68310000')
    answer.address = at('host-m1', FULL)
    await a.sendFrom(at(HERE, 'w1'), { to: named, text: 'hello', needsReply: true })
    answer.address = at('host-m1', 'a'.repeat(64))
    expect(await a.sendFrom(at(HERE, 'w1'), { to: named, text: 'again', needsReply: true })).toMatchObject({ ok: true })
    expect(kept).toEqual([at(HERE, `m1.${FULL}`), named])
  })

  it.each([
    ['a session of another computer', `m3.${FULL}`],
    ['a session of the hub itself', FULL],
    ['the person', 'person'],
  ])('on a machine, a session of a second computer answered as %s', async (_case, answered) => {
    const { a, kept, answer } = host((call) => ({ selfName: () => 'Box', hub: () => ({ name: 'Hub', reachable: true, you: 'm1', call }) }))
    const named = at(HUB, 'm2.68310000')
    const successor = at(HUB, 'm2.77310000-0000-4000-8000-000000000000')
    answer.address = successor
    await a.send('w1', { to: named, text: 'hello', needsReply: true })
    answer.address = at(HUB, answered)
    expect(await a.send('w1', { to: named, text: 'again', needsReply: true })).toMatchObject({ ok: true })
    expect(kept).toEqual([successor, named])
  })

  it("on a machine, a hub's session answered as the person", async () => {
    const { a, kept, answer } = host((call) => ({ selfName: () => 'Box', hub: () => ({ name: 'Hub', reachable: true, you: 'm1', call }) }))
    answer.address = at(HUB, 'person')
    expect(await a.send('w1', { to: at(HUB, FULL), text: 'hello', needsReply: true })).toMatchObject({ ok: true })
    expect(kept).toEqual([at(HUB, FULL)])
  })

  it.each([['m1.'], ['m1..x'], ['m1.-x']])("on a machine, the hub's name of this machine's own session that is no id: %s", async (own) => {
    const { a, kept, answer } = host((call) => ({ selfName: () => 'Box', hub: () => ({ name: 'Hub', reachable: true, you: 'm1', call }) }))
    const named = at(HUB, '68310000')
    answer.address = at(HUB, FULL)
    await a.send('w1', { to: named, text: 'hello', needsReply: true })
    answer.address = at(HUB, own)
    expect(await a.send('w1', { to: named, text: 'again', needsReply: true })).toMatchObject({ ok: true })
    expect(kept).toEqual([at(HUB, FULL), named])
  })
})
