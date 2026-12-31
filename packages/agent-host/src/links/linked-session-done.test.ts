import { afterEach, describe, expect, it, vi } from 'vitest'
import { inInbox, SessionInfo } from '@cc/protocol'
import { cleanups, authTo, runCleanups } from './links-world.test-helpers.js'
import { H1, hubHost, machineHost, W1 } from './reverse-link.test-helpers.js'
import { RemoteClient } from './remote-client.js'
import { isObj } from '../kernel/json-value.js'
import { eventually } from '../../../../tooling/test-timing.js'

afterEach(runCleanups)

const LINKED = `m1.${W1}`
const WINDOW = { client: 1, rights: 'full', window: true } as const

async function twoHosts() {
  const machine = await machineHost()
  const hub = await hubHost(machine.port, { mail: true })
  await eventually(() => hub.machine().status === 'connected')
  const listed = async (id: string) => {
    const list = (await hub.router.handle('sessions.list', {})) as unknown[]
    return SessionInfo.parse(list.find((s) => isObj(s) && s.id === id))
  }
  await listed(LINKED)
  const stopTurn = async (id: string) => {
    await hub.router.handle('agents.send', { sessionId: id, text: 'reach the usage limit' }, WINDOW)
    await vi.waitFor(async () => expect((await listed(id)).interruption).toMatchObject({ reason: 'limit' }))
  }
  const there = () => machine.mgr.table.sessionInfo(W1)!
  return { hub, listed, stopTurn, there }
}

async function windowOf(port: number) {
  const inbox = new Set<string>()
  const sessions = new Map<string, SessionInfo>()
  const show = (s: SessionInfo) => {
    sessions.set(s.id, s)
    if (inInbox(s)) inbox.add(s.id)
    else inbox.delete(s.id)
  }
  const client = new RemoteClient(
    { url: `ws://127.0.0.1:${port}`, auth: authTo(port) },
    {
      event: (e) => {
        const s = isObj(e) && typeof e.sessionId === 'string' ? sessions.get(e.sessionId) : undefined
        if (s && isObj(e) && e.type === 'interruption') show(SessionInfo.parse({ ...s, interruption: e.interruption }))
      },
    },
  )
  cleanups.push(() => client.close())
  client.connect()
  await eventually(() => client.connected)
  for (const s of SessionInfo.array().parse(await client.call('sessions.list', {}))) show(s)
  return { client, inbox, sessions }
}

describe('Done on a row of a machine that is not connected (#2815)', () => {
  it('is answered and listed at once, and the machine learns it when the link is back', async () => {
    const { hub, listed, stopTurn, there } = await twoHosts()
    await stopTurn(LINKED)

    await hub.router.handle('machines.disconnect', { machineId: 'm1' })
    await eventually(() => !hub.links.get('m1')!.reachable)
    const away = await listed(LINKED)
    expect(inInbox(away)).toBe(true)
    await expect(hub.router.handle('sessions.markRead', { sessionId: LINKED, seq: 0, at: away.interruption!.at }, WINDOW)).resolves.toEqual({ ok: true })
    expect(await listed(LINKED)).toMatchObject({ interruption: { seen: true } })
    expect(there().interruption).not.toHaveProperty('seen')

    await hub.router.handle('machines.reconnect', { machineId: 'm1' })
    await eventually(() => hub.machine().status === 'connected')
    expect(there().interruption).toMatchObject({ seen: true })
    expect(hub.store.settings.list('hub.pendingSessionMarks', () => true).read()).toEqual([])
  })

  it('clears an error that came after the last list from the machine (#3096)', async () => {
    const { hub, listed, there } = await twoHosts()
    await hub.router.handle('agents.send', { sessionId: LINKED, text: 'fail the turn' }, WINDOW)
    const copied = () => (hub.links.get('m1')!.lastKnown('sessions') ?? []).find((s) => isObj(s) && s.id === W1)
    await vi.waitFor(() => expect(copied()).toMatchObject({ state: 'error' }))
    await hub.router.handle('machines.disconnect', { machineId: 'm1' })
    await eventually(() => !hub.links.get('m1')!.reachable)

    const { lastSeq } = await listed(LINKED)
    await expect(hub.router.handle('sessions.clearError', { sessionId: LINKED, seq: lastSeq }, WINDOW)).resolves.toMatchObject({ cleared: true })
    await hub.router.handle('machines.reconnect', { machineId: 'm1' })
    await eventually(() => hub.machine().status === 'connected')
    expect(there().state).toBe('idle')
  })

  it('a Done given while the machine is coming back, after the hello gave its marks, reaches it in the same hello', async () => {
    const { hub, listed, stopTurn, there } = await twoHosts()
    await stopTurn(LINKED)
    const m1 = hub.links.get('m1')!
    await hub.router.handle('machines.disconnect', { machineId: 'm1' })
    await eventually(() => !m1.reachable)
    const { lastSeq, interruption } = await listed(LINKED)

    const apply = m1.sessionMarks.apply.bind(m1.sessionMarks)
    let once = true
    vi.spyOn(m1.sessionMarks, 'apply').mockImplementation(async (call, up) => {
      await apply(call, up)
      if (once) {
        once = false
        m1.sessionMarks.keep(W1, { seq: lastSeq, at: interruption!.at }, false)
      }
    })
    await hub.router.handle('machines.reconnect', { machineId: 'm1' })
    await eventually(() => there().interruption?.seen === true)
    await eventually(() => hub.machine().status === 'connected')
    expect((await listed(LINKED)).interruption).toMatchObject({ seen: true })
  })
})

describe('two windows on one Centralu (#3098)', () => {
  it.each([['its own', H1], ['a linked computer’s', LINKED]])('a stop of %s session opened in one window leaves the Inbox of both, and of one that connects later', async (_whose, id) => {
    const { hub, stopTurn } = await twoHosts()
    await stopTurn(id)
    const looking = await windowOf(hub.port)
    const inInboxView = await windowOf(hub.port)
    expect([looking.inbox.has(id), inInboxView.inbox.has(id)]).toEqual([true, true])

    const { lastSeq, interruption } = looking.sessions.get(id)!
    await looking.client.call('sessions.markRead', { sessionId: id, seq: lastSeq, at: interruption!.at })

    await eventually(() => !looking.inbox.has(id) && !inInboxView.inbox.has(id))
    expect((await windowOf(hub.port)).inbox.has(id)).toBe(false)
  })
})
