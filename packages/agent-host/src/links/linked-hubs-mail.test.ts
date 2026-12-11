import { afterEach, describe, expect, it } from 'vitest'
import { LinkedHubs } from './linked-hubs.js'
import { runCleanups } from './links-world.test-helpers.js'
import { hubHost, machineHost } from './reverse-link.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { startingHub } from './starting-hub.js'
import { peerAnswer, rpcError } from '../kernel/rpc-error.js'
import { MailAcross, mailPeers } from '../mail/mail.test-helpers.js'

/**
 * The machine's side of `hub.mail` (#2067 item 1, docs/plans/linked-mail.md §3): which hubs it keeps for mail, and what
 * a call to them comes to. The session's tool on top of it is linked-mail.test.ts.
 */

afterEach(runCleanups)

/** The hubs the machine has heard an offer from, whatever they offered */
const known = (hubs: LinkedHubs) => (hubs as unknown as { hubs: Map<string, unknown> }).hubs.size

describe('a linked machine keeps the hubs that take mail (#2067 item 1)', () => {
  it('keeps one that takes mail, and forgets it when the hub removes the machine', async () => {
    const machine = await machineHost()
    const hub = await hubHost(machine.port, { mail: true })
    await eventually(() => known(machine.hubs) === 1)
    // Removed while connected, the hub withdraws its offer though its switch was never on
    await hub.router.handle('machines.remove', { machineId: 'm1' })
    await eventually(() => known(machine.hubs) === 0)
  })

  it('records the hub whose connection created a session with fromHub, and none for a session it creates without', async () => {
    const machine = await machineHost()
    const hub = await hubHost(machine.port, { mail: true })
    await eventually(() => known(machine.hubs) === 1)
    const path = machine.store.projects.listProjects().find((p) => p.id === 'p-remote')!.path
    const create = (fromHub: boolean) =>
      hub.router.handle('agents.createSession', { projectId: 'm1.p-remote', cwd: path, tool: 'claude', ...(fromHub ? { fromHub: { callerPreset: 'ask' } } : {}) }) as Promise<{ id: string }>
    const [started, plain] = [await create(true), await create(false)]
    const here = (qualified: string) => qualified.slice('m1.'.length)
    expect(startingHub(machine.store.settings, here(started.id))).toEqual({ id: hub.id, name: 'Hub mac', apps: false })
    expect(startingHub(machine.store.settings, here(plain.id))).toBeNull()
  })

  it('a session a hub created on a connection before its offer arrived is recorded under it once it offers, and one on a connection that ended is not', () => {
    const recorded: [string, string][] = []
    const hubs = new LinkedHubs({ call: async () => ({}), record: (id, hub) => recorded.push([id, hub.name]) })
    hubs.awaitOffer(7, 'c1')
    hubs.awaitOffer(8, 'c2')
    hubs.gone(8)
    expect(recorded).toEqual([])
    hubs.offer(7, { hub: { id: 'hub-00000001', name: 'Hub mac' }, mail: true })
    hubs.offer(8, { hub: { id: 'hub-00000002', name: 'Laptop' }, mail: true })
    expect(recorded).toEqual([['c1', 'Hub mac']])
    // Recorded once: the next offer on the connection records nothing again
    hubs.offer(7, { hub: { id: 'hub-00000001', name: 'Hub mac' }, mail: true })
    expect(recorded).toHaveLength(1)
  })

  it('forgets a hub that offers neither mail nor apps', () => {
    const hubs = new LinkedHubs({ call: async () => ({}) })
    hubs.offer(7, { hub: { id: 'hub-00000001', name: 'Hub mac' }, mail: true })
    expect(known(hubs)).toBe(1)
    hubs.offer(7, { hub: { id: 'hub-00000001', name: 'Hub mac' } })
    expect(known(hubs)).toBe(0)
  })
})

describe('a message to a parent on a hub, as the machine sends it (#2067 item 1)', () => {
  const offer = (hubs: LinkedHubs, o: { client?: number; id?: string; name?: string; mail?: boolean } = {}) =>
    hubs.offer(o.client ?? 7, { hub: { id: o.id ?? 'hub-00000001', name: o.name ?? 'Hub mac' }, ...(o.mail === false ? {} : { mail: true }) })
  const MAC = { id: 'hub-00000001', name: 'Hub mac' }
  const LAPTOP = { id: 'hub-00000002', name: 'Laptop' }
  /** The machine's mail across, over `hubs`, for a session `started` by that hub (none: started before the record) */
  const across = (hubs: LinkedHubs, started: { id: string; name: string } | null) => {
    const a = new MailAcross({
      hostId: 'hub-0000000f',
      mailbox: { sessionAddress: (id: string) => `session:hub-0000000f/${id}`, mintId: () => 'hub-0000000f.m_01JX0000000000000000000000' } as never,
      records: {} as never,
      reach: { labelOf: () => 'child', projectOf: () => null, untrusted: () => false, projectLabel: (p) => p, mayWrite: () => null, isAssistant: () => false, gone: () => false, shownId: (a) => a },
      ownEntries: () => [],
      soon: () => {},
    })
    a.linkUp(mailPeers({ hostId: 'hub-0000000f', selfName: () => 'Box', hubs, settings: { appSetting: () => (started ? JSON.stringify(started) : null) } }))
    return (text: string) => a.send('c1', { to: 'parent', text, needsReply: false })
  }

  it('goes to the hub that started the session and to no other, which never reads the text', async () => {
    const calls: { client: number; params: unknown }[] = []
    const hubs = new LinkedHubs({ call: async (client, _m, params) => (calls.push({ client, params }), { ok: true, messageId: 'msg-1', to: 'h1', address: '' }) })
    offer(hubs, { client: 7 })
    offer(hubs, { client: 8, ...LAPTOP })
    expect(await across(hubs, LAPTOP)('hello')).toEqual({ ok: true, messageId: 'msg-1', to: 'h1', address: '', computer: 'Laptop', ended: null, withdrawn: [] })
    // The id is this computer's: a second send of the same words after a lost answer goes under it (#2067)
    expect(calls).toEqual([{ client: 8, params: { sessionId: 'c1', name: 'child', text: 'hello', needsReply: false, id: 'hub-0000000f.m_01JX0000000000000000000000' } }])
    // Another hub being down does not stand in the way, nor is it named
    hubs.gone(7)
    expect(await across(hubs, LAPTOP)('again')).toMatchObject({ ok: true, computer: 'Laptop' })
    // The connection a hub offered on names it, for the session it creates there
    expect([hubs.on(8), hubs.on(7), hubs.on(9)]).toEqual([{ ...LAPTOP, apps: false }, undefined, undefined])
  })

  it('says each cause: no hub recorded, that hub not linked or down, a link failing during the send', async () => {
    const answer: { fn: () => Promise<unknown> } = { fn: async () => ({ ok: true, messageId: 'msg-1', to: 'h1', address: '' }) }
    const calls: number[] = []
    const hubs = new LinkedHubs({ call: (client) => (calls.push(client), answer.fn()) })
    offer(hubs)
    // A session started by a build from before the record: nothing says which computer, and nothing is sent anywhere
    expect(await across(hubs, null)('hello')).toEqual({
      ok: false,
      why: 'elsewhere',
      said: { fact: 'parent_unknown' },
    })
    expect(await across(hubs, LAPTOP)('hello')).toEqual({
      ok: false,
      why: 'link_down',
      said: { fact: 'unlinked', computer: 'Laptop' },
    })
    expect(calls).toEqual([])
    answer.fn = () => Promise.reject(new Error('the connection closed'))
    expect(await across(hubs, MAC)('hello')).toEqual({
      ok: false,
      why: 'link_down',
      said: { fact: 'unsure', computer: 'Hub mac', error: 'the connection closed' },
    })
    // The error's own full stop (or several) is not part of the fact: the sentence that carries it ends its own
    answer.fn = () => Promise.reject(new Error('the connection closed...'))
    expect(await across(hubs, MAC)('hello')).toMatchObject({ said: { fact: 'unsure', error: 'the connection closed' } })
    // An error the hub answered itself: it was there, and whether it wrote before the error cannot be told, so nothing is promised
    answer.fn = () => Promise.reject(peerAnswer(rpcError('Too many calls at once; try again shortly', 'internal', { retryable: true })))
    expect(await across(hubs, MAC)('hello')).toEqual({
      ok: false,
      why: 'refused',
      said: { fact: 'unsure', computer: 'Hub mac', error: 'Too many calls at once; try again shortly' },
    })
    // The same error that no one answered (a timeout, a closed connection) stays a lost link
    answer.fn = () => Promise.reject(rpcError('The other side did not answer hub.mail in time', 'internal', { retryable: true }))
    expect(await across(hubs, MAC)('hello')).toMatchObject({ ok: false, why: 'link_down' })
    // Its connection gone, the hub is not called at all
    calls.length = 0
    hubs.gone(7)
    expect(await across(hubs, MAC)('hello')).toEqual({ ok: false, why: 'link_down', said: { fact: 'away', computer: 'Hub mac' } })
    expect(calls).toEqual([])
  })

  // #2703: a copy kept under the short id the sender used matched no reply or receipt from the hub, which names the session whole
  it("keeps its copy under the session the hub completed a short id to, and under the id it used when the hub names another", async () => {
    const FULL = (lead: string) => `session:${MAC.id}/${lead}-0000-4000-8000-000000000000`
    const answer = { address: '' }
    const kept: string[] = []
    const hubs = new LinkedHubs({ call: async () => ({ ok: true, messageId: `${MAC.id}.m_01JX0000000000000000000001`, to: 'h1', address: answer.address }) })
    offer(hubs)
    const a = new MailAcross({
      hostId: 'hub-0000000f',
      mailbox: { sessionAddress: (id: string) => `session:hub-0000000f/${id}`, mintId: () => 'hub-0000000f.m_01JX0000000000000000000000', sentAcross: (_from: string, m: { to: string }) => kept.push(m.to) } as never,
      records: { messages: { message: () => undefined } } as never,
      reach: { labelOf: () => 'child', projectOf: () => null, untrusted: () => false, projectLabel: (p) => p, mayWrite: () => null, isAssistant: () => false, gone: () => false, shownId: (a) => a },
      ownEntries: () => [],
      soon: () => {},
    })
    a.linkUp(mailPeers({ hostId: 'hub-0000000f', selfName: () => 'Box', hubs, settings: { appSetting: () => null } }))
    const short = `session:${MAC.id}/68310000`
    answer.address = FULL('68310000')
    expect(await a.send('c1', { to: short, text: 'which branch?', needsReply: true })).toMatchObject({ ok: true, address: FULL('68310000') })
    answer.address = FULL('77310000')
    await a.send('c1', { to: short, text: 'and the tag?', needsReply: true })
    expect(kept).toEqual([FULL('68310000'), short])
  })

  it('a hub that offers mail with its switch off takes mail; off without mail forgets it', async () => {
    const calls: string[] = []
    const hubs = new LinkedHubs({ call: async (_c, method) => (calls.push(method), method === 'hub.mail' ? { ok: true, messageId: 'msg-1', to: 'h1', address: '' } : {}) })
    offer(hubs)
    expect(await across(hubs, MAC)('hello')).toEqual({ ok: true, messageId: 'msg-1', to: 'h1', address: '', computer: 'Hub mac', ended: null, withdrawn: [] })
    expect(calls).toEqual(['hub.mail'])
    offer(hubs, { mail: false })
    expect(await across(hubs, MAC)('hello')).toMatchObject({ ok: false, why: 'link_down' })
  })
})
