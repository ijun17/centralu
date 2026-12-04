import { mailInput } from '../mail/mail-tool.test-helpers.js'
import { BODY_CHARS } from '../mail/mailbox.js'
import { afterEach, describe, expect, it } from 'vitest'
import { runCleanups } from './links-world.test-helpers.js'
import { hubHost, machineHost, W1, C1, C2, H1, remoteChild } from './reverse-link.test-helpers.js'
import type { RemoteAgent } from '../sessions/remote-agents.js'
import { startedByHubKey, startingHub } from '../sessions/hub-preset.js'
import { sessionAddress } from '../mail/address.js'
import { SLOW, eventually } from '../../../../tooling/test-timing.js'

/**
 * Mail from a session a hub started on a linked machine to the session there that started it (#2067 item 1,
 * docs/plans/linked-mail.md §3): `parent` reaches the hub over the link the hub opened, the hub writes the message, and a
 * send the link refuses is written nowhere, so the same text may be sent again. Two real hosts in one process, each with
 * its own store, manager, mail and server, linked over a loopback socket.
 */

afterEach(runCleanups)

/** The hub's record of the child it started on the machine (`RemoteAgents`), as start_agent writes it */

type Hub = Awaited<ReturnType<typeof hubHost>>
type Machine = Awaited<ReturnType<typeof machineHost>>

/** A session's address on the host it is on (each host's mail has its own id, `hubSelfId`) */
const at = (host: Hub | Machine, sessionId: string) => sessionAddress(host.id, sessionId)

/** Messages a session sent, by its address on that host */
const sentBy = (host: Hub | Machine, sessionId: string) => host.store.mailbox.postsSince(at(host, sessionId), 0)

/** What the hub's parent `h1` was sent by the child, with its row */
function received(hub: Hub, childId = C1) {
  return hub.store.mailbox
    .feedOf(at(hub, H1), { limit: 50 })
    .filter((m) => m.sender === at(hub, `m1.${childId}`))
    .map((m) => ({ body: m.body, needsReply: m.needsReply, row: hub.store.mailbox.recipient(m.id, at(hub, H1)) }))
}

/** Whether the machine has heard the hub's offer (its mail too) */
const offered = (machine: Machine, n = 1) => (machine.hubs as unknown as { hubs: Map<string, unknown> }).hubs.size >= n

/**
 * A machine whose session `c1` a hub started, and that hub (its switch for asks off unless `asks`), with the child in its
 * record when `records`
 */
async function rig(o: { asks?: boolean; hub?: Parameters<typeof hubHost>[1]; records?: boolean } = {}) {
  const machine = await machineHost({ sessions: ['w1', 'c1'], fromHub: ['c1'], mail: true })
  const hub = await hubHost(machine.port, { mail: true, ...(o.records !== false ? { children: [remoteChild('c1')] } : {}), ...o.hub })
  await eventually(() => hub.machine().status === 'connected')
  if (o.asks) await hub.router.handle('machines.setAsks', { machineId: 'm1', on: true })
  if (o.hub?.mail !== 'before' || o.asks) await eventually(() => offered(machine))
  startedBy(machine, C1, hub)
  return { machine, hub }
}

/** The machine's record of the hub that started a session, as `agents.createSession` writes it from the connection */
const startedBy = (machine: Machine, sessionId: string, hub: Hub) => machine.store.settings.setAppSetting(startedByHubKey(sessionId), JSON.stringify({ id: hub.id, name: hub.name }))

/** The child's `mail` tool, as its session calls it */
const send = (machine: Machine, text: string, more: { kind?: string; from?: string; to?: string } = {}) =>
  machine.mgr.runCentraluTool(more.from ?? C1, 'mail', mailInput({ action: 'send', to: more.to ?? 'parent', text, ...(more.kind ? { kind: more.kind } : {}) }))

describe('parent from a session a hub started on a linked machine (#2067 item 1)', () => {
  it('reaches the session that started it on the hub, written there, with a copy here under the same id, with the asks switch off', async () => {
    const { machine, hub } = await rig()
    expect(hub.machine().asks).toEqual({ on: false, note: null })
    const r = await send(machine, 'the build is green')
    expect(r).toEqual({ text: expect.stringMatching(/^Sent to "h1 on Hub mac" \(hub-mac\.68310000\) as \S+\. You are woken when it answers; meanwhile do other work or end your turn\.$/) })
    // A question asks for a reply there, as a reply reaches the machine (#2067 item 2)
    expect(received(hub)).toEqual([{ body: 'the build is green', needsReply: true, row: expect.objectContaining({ recipient: at(hub, H1) }) }])
    // The id the child was told is the hub's message
    const id = / as (\S+)\. /.exec(r.text)![1]!
    expect(hub.store.mailbox.message(id)).toMatchObject({ sender: at(hub, `m1.${C1}`), body: 'the build is green' })
    // The parent reads the child by its name on its machine, not by an address
    expect(hub.mail!.mailbox.labelOf(at(hub, `m1.${C1}`))).toBe('c1 on Remote box')
    // The machine keeps its copy, under the hub's id, to the parent's address there
    expect(machine.store.mailbox.message(id)).toMatchObject({ sender: at(machine, C1), body: 'the build is green' })
    expect(machine.store.mailbox.recipient(id, at(hub, H1))).toBeDefined()
    // A note is a note there too
    await send(machine, 'fyi: done', { kind: 'note' })
    expect(received(hub).find((m) => m.body === 'fyi: done')).toMatchObject({ needsReply: false })
  })

  it('is refused at once while the link is down, written nowhere, and the same text goes once the link is back', async () => {
    const { machine, hub } = await rig()
    await hub.router.handle('machines.disconnect', { machineId: 'm1' })
    await eventually(() => (machine.hubs as unknown as { hubs: Map<string, { client: number | null }> }).hubs.values().next().value?.client === null)
    expect(await send(machine, 'are you there?')).toEqual({ text: 'Not sent: Hub mac is not reachable right now, so nothing was sent. Send it again once the link is back.', isError: true })
    expect(received(hub)).toEqual([])
    expect(sentBy(machine, C1)).toBe(0)
    // The retry rule: the refused send counted nowhere, so the same words are not a repeat
    await hub.router.handle('machines.reconnect', { machineId: 'm1' })
    await eventually(() => hub.machine().status === 'connected')
    await eventually(async () => !(await send(machine, 'are you there?')).isError)
    expect(received(hub).map((m) => m.body)).toEqual(['are you there?'])
  })

  it('a body over the mailbox limit is refused here in its words and never crosses; an error the hub answers is its refusal, not a lost link', async () => {
    const { machine, hub } = await rig()
    // One limit, the mailbox's (design §5.3), here and across
    for (const n of [250_000, BODY_CHARS + 1]) expect(await send(machine, 'x'.repeat(n))).toMatchObject({ text: expect.stringMatching(/^Not sent: mail holds at most 19,000 characters\./), isError: true })
    expect(hub.heard).toEqual([])
    expect(await send(machine, 'z'.repeat(BODY_CHARS))).toMatchObject({ text: expect.stringMatching(/^Sent /) })
    expect(received(hub).map((m) => m.body.length)).toEqual([BODY_CHARS])
  })

  it('a session the hub no longer knows is refused as gone, and nothing is written on either side', async () => {
    const { machine, hub } = await rig({ records: false })
    expect(await send(machine, 'hello parent')).toEqual({ text: `Not sent: Hub mac no longer has the session that started this one (it was archived or deleted there, or its record of this session is gone), so nothing was sent. No session there waits for this one's answer.`, isError: true })
    expect([sentBy(hub, `m1.${C1}`), sentBy(machine, C1)]).toEqual([0, 0])
  })

  it('a child start_agent started reaches the session that started it, with nothing recorded by hand', async () => {
    const origin = 'https://github.com/me/app'
    const machine = await machineHost({ mail: true, origin })
    const hub = await hubHost(machine.port, { mail: true, origin })
    await eventually(() => hub.machine().status === 'connected')
    await eventually(() => offered(machine))
    // Work given to another computer waits for the person to trust the project
    await hub.mgr.setProjectTrusted('p-hub', true)
    expect(await hub.mgr.sessions.start(H1, { task: 'say hello', machine: 'Remote box' }, () => false)).toEqual({ state: 'waiting' })
    await hub.answer('allow')
    await eventually(() => hub.store.settings.appSetting('remote_agents')?.includes(`"callerId":"${H1}"`) === true)
    const r = (JSON.parse(hub.store.settings.appSetting('remote_agents')!) as { sessionId: string }[])[0]!
    const childId = r.sessionId.replace(/^m1\./, '')
    // Its task comes as mail from the hub that needs its reply, as written (design §6, §12: no frame); the start's record is kept before it is sent
    await eventually(() => machine.store.mailbox.feedOf(at(machine, childId), { limit: 5 }).find((m) => m.needsReply)?.body === 'say hello')
    // The machine recorded the hub from the connection the start came in on, and the hub recorded its parent
    expect(startingHub(machine.store.settings, childId)).toEqual({ id: hub.id, name: 'Hub mac', apps: false })
    expect(await send(machine, 'done: hello said', { from: childId })).toEqual({ text: expect.stringMatching(/^Sent to "h1 on Hub mac" /) })
    expect(received(hub, childId).map((m) => m.body)).toEqual(['done: hello said'])
    // Git checkouts and a card: room for a loaded machine, as links.test.ts gives its start_agent rig
  }, 60_000 * SLOW)

  it('a parent trashed on the hub is said as gone', async () => {
    const { machine, hub } = await rig()
    expect(await send(machine, 'before')).toMatchObject({ text: expect.stringMatching(/^Sent /) })
    await hub.mgr.trash.trashSession(H1)
    expect(await send(machine, 'after')).toEqual({ text: `Not sent: hub-mac.${H1} is gone from Hub mac: it is in the session archive there or deleted, so nothing was written.`, isError: true })
    expect(hub.heard.map((p) => p.text)).toEqual(['before', 'after'])
  })

  it('a hub from before it is named as the cause while its asks switch is on; while it is off it never offered, and is said as not linked or older', async () => {
    const on = await rig({ asks: true, hub: { mail: 'before' } })
    expect(await send(on.machine, 'hello')).toEqual({
      text: "Not sent: Hub mac runs an older Centralu, which mail does not reach. Update it there.",
      isError: true,
    })
    expect(sentBy(on.hub, `m1.${C1}`)).toBe(0)
    await runCleanups()

    const off = await rig({ hub: { mail: 'before' } })
    expect(await send(off.machine, 'hello')).toEqual({
      text: 'Not sent: Hub mac, which started this session, is not linked to this computer right now (or runs a Centralu from before mail crossed computers), so nothing was sent. Send it again once the link is back.',
      isError: true,
    })
  })

  it('with two hubs linked, goes to the one that started the session, and the other never reads it', async () => {
    const machine = await machineHost({ sessions: ['w1', 'c1', 'c2'], fromHub: ['c1', 'c2'], mail: true })
    const a = await hubHost(machine.port, { name: 'Hub mac', mail: true, children: [remoteChild('c1')] })
    const b = await hubHost(machine.port, { name: 'Laptop', mail: true, children: [remoteChild('c2')] })
    await eventually(() => offered(machine, 2))
    startedBy(machine, C1, a)
    startedBy(machine, C2, b)
    expect((await send(machine, 'from c2', { from: C2 })).text).toMatch(/^Sent to "h1 on Laptop" /)
    expect((await send(machine, 'from c1')).text).toMatch(/^Sent to "h1 on Hub mac" /)
    expect(received(a).map((m) => m.body)).toEqual(['from c1'])
    expect(received(b, C2).map((m) => m.body)).toEqual(['from c2'])
    expect(a.heard.map((p) => p.text)).toEqual(['from c1'])
    expect(b.heard.map((p) => p.text)).toEqual(['from c2'])
    // The hub that started it being down is said, by its name; the other's link does not stand in for it
    await b.stop()
    await eventually(() => [...(machine.hubs as unknown as { hubs: Map<string, { id: string; client: number | null }> }).hubs.values()].some((h) => h.id === b.id && h.client === null))
    expect(await send(machine, 'from c2 again', { from: C2 })).toEqual({ text: expect.stringMatching(/^Not sent: Laptop is not reachable right now/), isError: true })
    expect(a.heard.map((p) => p.text)).toEqual(['from c1'])
  })

  it('a session no hub started keeps its own parent rule, and nothing reaches a hub', async () => {
    const { machine, hub } = await rig()
    expect(await send(machine, 'hello', { from: W1 })).toEqual({ text: 'Not sent: the person started you, so you have no parent. Instead: send to "person".', isError: true })
    expect(sentBy(hub, `m1.${W1}`)).toBe(0)
  })
})
