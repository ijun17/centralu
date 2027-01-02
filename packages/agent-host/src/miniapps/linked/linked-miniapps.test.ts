import { afterEach, describe, expect, it, vi } from 'vitest'
import * as kit from '../runtime/test-helpers.js'
import { insideProjectRefusal } from '../runtime/runtime.js'
import { sessionAddress } from '../../kernel/address.js'
import { LinkedMiniapps, type LinkedTool } from './linked-miniapps.js'
import { miniappsPeers } from './miniapps-across.js'
import { compareVersions } from '../../links/versions.js'

import { runCleanups } from '../../links/links-world.test-helpers.js'
import { hubHost, machineHost, H1 } from '../../links/reverse-link.test-helpers.js'
import { eventually } from '../../../../../tooling/test-timing.js'
import { runTool } from '../../tools/runner.js'
import { PARENT, contextFor, world as toolsWorld } from '../../tools/tools.test-helpers.js'

const LONG_AGO_MS = 60 * 60_000

afterEach(runCleanups)

const text = (r: { content: unknown[] }) => r.content.map((c) => (c as { text?: string }).text ?? '').join('\n')

async function world(o: { machineApps?: true | 'before'; mail?: true } = {}) {
  const machine = await machineHost({ apps: o.machineApps ?? true })
  machine.apps!.plant(kit, 'p-remote', 'board', { root: true })
  const hub = await hubHost(machine.port, { apps: true, ...(o.mail ? { mail: o.mail } : {}) })
  await eventually(() => hub.machine().status === 'connected')
  await eventually(() => machine.hubs.appsOn !== undefined && !!hub.links.get('m1')?.answersApps === (o.machineApps !== 'before'))
  await hub.mgr.projects.registry.setProjectTrusted('p-hub', true)
  const access = hub.mgr.apps.appAccess!
  const live = hub.mgr.apps.sessionAppsHub()!.attach({ id: H1, kind: 'worker', projectId: 'p-hub' })
  return { machine, hub, access, live }
}

describe("a hub's session uses a machine's project app (#1938)", () => {
  it('finds it by machine and project, attaches it with no card, and calls it there', async () => {
    const { machine, hub, access, live } = await world()
    expect(await access.refreshLinked(H1)).toEqual([])
    const found = access.find(H1)
    expect(found).toMatchObject({ ok: true, apps: [{ ref: 'board', project: 'remote-project', machine: 'Remote box' }] })

    expect(await access.attach(H1, 'Remote box/remote-project/board')).toMatchObject({ ok: true, server: 'app-board' })
    expect(hub.mgr.table.listSessions().find((s) => s.id === H1)?.pendingApproval ?? null).toBeNull()

    const r = await live.call('app-board', 'peek', {})
    expect(text(r)).toBe('peeked')
    const rows = machine.apps!.rt.runs({ projectId: 'p-remote', appId: 'board' })
    expect(rows).toMatchObject([{ tool: 'peek', status: 'ok', callerKind: 'session', callerSessionId: `${hub.id}.${H1}` }])
    expect(hub.apps!.rt.list()).toEqual([])

    const poking = live.call('app-board', 'poke', { to: 3 })
    expect(text(await poking)).toBe('poked 3')
  })

  it("does not offer the machine's inner app, nor attach it, nor run it there; its root app it does (owner)", async () => {
    const { machine, hub, access } = await world()
    machine.apps!.plant(kit, 'p-remote', 'secret')
    await access.refreshLinked(H1)
    expect(access.find(H1)).toMatchObject({ ok: true, apps: [{ ref: 'board' }] })
    expect(await access.attach(H1, 'Remote box/remote-project/secret')).toEqual({ ok: false, unknown: true })
    const asked = await hub.links.get('m1')!.call('host.appCall', { session: H1, call: 'c1', projectId: 'p-remote', appId: 'secret', tool: 'peek', args: {}, waitMs: 5_000 })
    expect(asked).toMatchObject({ status: 'rejected', error: insideProjectRefusal('remote-project/secret') })
    expect(machine.apps!.rt.runs({ projectId: 'p-remote', appId: 'secret' })).toEqual([])
    expect(await access.attach(H1, 'Remote box/remote-project/board')).toMatchObject({ ok: true, server: 'app-board' })
  })

  it("leaves out an inner app a machine of an earlier build still lists, shared there, and does not attach it", async () => {
    const answer = { apps: [
      { projectId: 'p', project: 'remote-project', appId: 'secret', name: 'Secret', description: '', tools: null },
      { projectId: 'p', project: 'remote-project', appId: 'board', name: 'Board', description: '', root: true, tools: null },
    ] }
    const linked = new LinkedMiniapps()
    linked.peers.set({
      machines: () => [{ id: 'm1', name: 'Remote box', reachable: true, answers: true, gives: false, call: async () => answer }],
      startedBy: () => null,
    })
    expect(await linked.refresh(H1)).toEqual({ away: [] })
    expect(linked.infos(H1).map((a) => [a.projectId, a.appId, a.root])).toEqual([['m1.p', 'board', true]])
  })

  it("names a machine's app with no joiner in its name", async () => {
    const answer = { apps: [{ projectId: 'p', project: 'remote-project', appId: 'board', name: 'Bo\u00adard', description: '', root: true, tools: null }] }
    const linked = new LinkedMiniapps()
    linked.peers.set({
      machines: () => [{ id: 'm1', name: 'Remote box', reachable: true, answers: true, gives: false, call: async () => answer }],
      startedBy: () => null,
    })
    await linked.refresh(H1)
    expect(linked.infos(H1).map((a) => a.name)).toEqual(['Bo ard'])
  })

  it('is not offered, and is refused there, once the person turns it off on the machine from the hub window', async () => {
    const { machine, hub, access, live } = await world()
    await access.refreshLinked(H1)
    expect(await access.attach(H1, 'Remote box/remote-project/board')).toMatchObject({ ok: true })

    await hub.router.handle('miniapps.setUsedIn', { projectId: 'm1.p-remote', miniappId: 'board', projects: ['m1.p-remote', 'm1.p-other'] })
    expect(machine.apps!.rt.list().find((a) => a.appId === 'board')?.usedIn).toEqual(['p-remote', 'p-other'])
    await expect(hub.router.handle('miniapps.setUsedIn', { projectId: 'm1.p-remote', miniappId: 'board', projects: ['p-hub'] })).rejects.toThrow()
    await hub.router.handle('miniapps.setOff', { projectId: 'm1.p-remote', appId: 'board', off: true })
    expect(machine.apps!.rt.list().find((a) => a.appId === 'board')).toMatchObject({ status: 'stopped', off: true })
    const r = await live.call('app-board', 'peek', {})
    expect(r.isError).toBe(true)
    expect(machine.apps!.rt.runs({ projectId: 'p-remote', appId: 'board' })).toEqual([])
    await access.refreshLinked(H1)
    expect(access.find(H1)).toEqual({ ok: true, apps: [] })
  })

  it('answers that the machine is away, naming it, and runs nothing; a link lost mid-call says it may have run, with its run id', async () => {
    const { machine, hub, access, live } = await world()
    await access.refreshLinked(H1)
    await access.attach(H1, 'Remote box/remote-project/board')

    const asks = vi.spyOn(hub.links.get('m1')!, 'call')
    const holding = live.call('app-board', 'hold', {})
    await eventually(() => machine.apps!.rt.runs({ projectId: 'p-remote', appId: 'board' }).some((r) => r.status === 'running'))
    const runId = machine.apps!.rt.runs({ projectId: 'p-remote', appId: 'board' })[0]!.id
    await eventually(() => asks.mock.calls.filter(([method]) => method === 'host.appCall').length > 1)
    await machine.close()
    const lost = await holding
    expect(lost.isError).toBe(true)
    expect(text(lost).match(/may or may not/g)).toHaveLength(1)
    expect(text(lost)).toContain(`miniapp(action="call", args={miniapp: "board", tool: "run_status", input: {"run_id":"${runId}"}})`)

    await eventually(() => hub.machine().status !== 'connected')
    const r = await live.call('app-board', 'peek', {})
    expect(r.isError).toBe(true)
    expect(text(r)).toMatch(/Remote box is not reachable.*nothing ran/)
  })

  it('tells the session in its mail, once the machine is back, that its call while away did not run', async () => {
    const { machine, hub, access, live } = await world({ mail: true })
    await access.refreshLinked(H1)
    await access.attach(H1, 'Remote box/remote-project/board')
    await machine.bounce(undefined, async () => {
      await eventually(() => hub.machine().status !== 'connected')
      expect(text(await live.call('app-board', 'peek', {}))).toMatch(/Remote box is not reachable.*nothing ran/)
    })
    const mail = () => hub.store.mailbox.messages.feedOf(sessionAddress(hub.id, H1), { limit: 5 }).map((m) => m.body)
    await eventually(() => mail().length > 0)
    expect(mail()).toEqual(['Remote box is reachable again; board was not called while it was away. Call it again if it is still needed.'])
    expect(machine.apps!.rt.runs({ projectId: 'p-remote', appId: 'board' })).toEqual([])
  })

  it('withdraws a call there when the caller cancels it', async () => {
    const { machine, access, live } = await world()
    await access.refreshLinked(H1)
    await access.attach(H1, 'Remote box/remote-project/board')
    const abort = new AbortController()
    const holding = live.call('app-board', 'hold', {}, { signal: abort.signal })
    await eventually(() => machine.apps!.rt.runs({ projectId: 'p-remote', appId: 'board' }).some((r) => r.status === 'running'))
    abort.abort()
    await holding
    await eventually(() => machine.apps!.rt.runs({ projectId: 'p-remote', appId: 'board' })[0]?.status === 'cancelled')
  })

  it('answers run_status from the machine for a call that ended past its wait', async () => {
    const { machine, access, live } = await world()
    await access.refreshLinked(H1)
    await access.attach(H1, 'Remote box/remote-project/board')
    const app = live.current().find((a) => a.server === 'app-board')!.name
    const holding = runTool({ ...contextFor(PARENT, toolsWorld(), { apps: { live: () => live } }), waitMs: 3_000 }, 'miniapp', { action: 'call', args: { miniapp: app, tool: 'hold' } })
    const first = await holding
    expect(first.text).toContain('This call is still running (past 3 s).')
    const runId = (first.structuredContent as { runId: string }).runId
    machine.apps!.open('board')
    await eventually(() => machine.apps!.rt.runs({ projectId: 'p-remote', appId: 'board' })[0]?.status === 'ok')
    await eventually(async () => text(await live.call('app-board', 'run_status', { run_id: runId })).includes('released'))
  })

  it('answers run_status while the machine is away that the run cannot be looked up, never that it has finished (#2940)', async () => {
    const { machine, hub, access, live } = await world()
    await access.refreshLinked(H1)
    await access.attach(H1, 'Remote box/remote-project/board')
    const app = live.current().find((a) => a.server === 'app-board')!.name
    const holding = runTool({ ...contextFor(PARENT, toolsWorld(), { apps: { live: () => live } }), waitMs: 3_000 }, 'miniapp', { action: 'call', args: { miniapp: app, tool: 'hold' } })
    const runId = ((await holding).structuredContent as { runId: string }).runId
    await machine.close()
    await eventually(() => hub.machine().status !== 'connected')
    const lookUp = () => live.call('app-board', 'run_status', { run_id: runId })
    await eventually(async () => (await lookUp()).structuredContent?.status !== 'running')
    const status = await lookUp()
    expect(status.isError).toBe(true)
    expect(text(status)).toBe(`Remote box is not reachable right now, so run ${runId} cannot be looked up; it has not been reported finished. Try again once its link is back.`)
  })

  it('answers every run_status of a run whose call the link lost from the machine once it is back, never from the lost call (#2977)', async () => {
    const { machine, hub, access, live } = await world()
    await access.refreshLinked(H1)
    await access.attach(H1, 'Remote box/remote-project/board')
    const app = live.current().find((a) => a.server === 'app-board')!.name
    const holding = runTool({ ...contextFor(PARENT, toolsWorld(), { apps: { live: () => live } }), waitMs: 3_000 }, 'miniapp', { action: 'call', args: { miniapp: app, tool: 'hold' } })
    const runId = ((await holding).structuredContent as { runId: string }).runId
    await machine.bounce(undefined, async () => {
      await eventually(() => hub.machine().status !== 'connected')
    })
    await eventually(() => hub.machine().status === 'connected')
    machine.apps!.open('board')
    await eventually(() => machine.apps!.rt.runs({ projectId: 'p-remote', appId: 'board' })[0]?.status === 'ok')
    const lookUp = () => live.call('app-board', 'run_status', { run_id: runId })
    await eventually(async () => text(await lookUp()).includes('released'))
    const again = await lookUp()
    expect(again.isError).toBe(false)
    expect(again.structuredContent).toMatchObject({ runId, status: 'ok' })
    expect(text(again)).toContain('released')
  })

  const board = { projectId: 'm1.p', appId: 'board' }
  const offered = { apps: [{ projectId: 'p', project: 'shop', appId: 'board', name: 'Board', description: '', root: true, tools: null }] }
  it.each([
    { what: 'does not answer in time', fails: { data: { reason: 'no_answer', within: 4000 } }, why: 'did not answer within 4 seconds', again: 'Try again in a moment.', lost: 'Box could not be asked just now (did not answer within 4 seconds)', then: 'Do not call it again: ' },
    { what: 'refuses', fails: { message: 'Too many calls at once; try again shortly' }, why: 'Too many calls at once; try again shortly', again: 'Try again in a moment.', lost: 'Box could not be asked just now (Too many calls at once; try again shortly)', then: 'Do not call it again: ' },
    { what: 'loses its link', fails: { data: { reason: 'dropped' } }, why: 'its link dropped before it answered', again: 'Try again once its link is back.', lost: 'The link to Box was lost during the call', then: 'Do not call it again: once the link is back, ' },
  ])('says of a connected computer that $what just that, for the list, a look-up and a call, and never that a run has finished (#2940, #3474)', async ({ fails, why, again, lost, then }) => {
    let silentAfter = 1
    const call = async (method: string) => {
      if (silentAfter-- > 0) return method === 'apps' ? offered : { runId: 'run_1', status: 'running', result: null, error: null, durationMs: 0 }
      throw Object.assign(new Error('The machine did not answer'), { code: 'internal', ...fails })
    }
    const linked = new LinkedMiniapps()
    linked.peers.set({ machines: () => [{ id: 'm1', name: 'Box', reachable: true, answers: true, gives: true, call }], startedBy: () => null })
    await linked.refresh(H1)
    expect(await linked.runStatus(H1, board, 'run_1')).toEqual({ notLookedUp: `Box could not be asked just now (${why}), so run run_1 cannot be looked up; it has not been reported finished. ${again}` })
    expect((await linked.call(H1, board, 'peek', {})).error).toBe(`${lost}, so Board on Box may or may not have done this. Its run id there is not known: check what it did before calling it again.`)
    silentAfter = 1
    expect((await linked.call(H1, board, 'peek', {})).error).toContain(`${lost}, so Board on Box may or may not have done this. ${then}miniapp(action="call"`)
    expect(await linked.refresh(H1)).toEqual({ away: [{ name: 'Box', why }] })
  })

  it('says of a connected computer that has not answered whether it takes mini app calls that it did not answer, not that it is out of reach (#3474)', async () => {
    const box = { id: 'm1', name: 'Box', reachable: true, down: {}, answersApps: true, call: async () => offered }
    const linked = new LinkedMiniapps()
    linked.peers.set(miniappsPeers({ machines: { get: () => box, all: () => [box] } }))
    const told: string[] = []
    linked.tell.set((_session, body) => told.push(body))
    await linked.refresh(H1)
    box.answersApps = false
    expect((await linked.call(H1, board, 'peek', {})).error).toBe('Box could not be asked just now (did not answer in time), so Board on Box was not called; nothing ran. Try again in a moment.')
    expect(await linked.refresh(H1)).toEqual({ away: [{ name: 'Box', why: 'did not answer in time' }] })
    box.answersApps = true
    linked.back('m1')
    expect(told).toEqual([])
  })

  const at = (version: string) => ({ version, protocolVersion: 1, dev: false })
  it.each([
    { what: 'too old', down: { versions: compareVersions(at('0.1.0-beta.131'), at('0.1.0-beta.114')) }, why: 'runs Centralu 0.1.0-beta.114, too old for this computer', phrase: 'runs Centralu 0.1.0-beta.114, too old for this computer; ask the person to update it (Settings, Machines)', again: 'Try again once it is updated.' },
    { what: 'disconnected by the person', down: { waitsForPerson: true as const }, why: 'not connected until the person connects it', phrase: 'is not connected, and nothing here connects it by itself; ask the person to connect it (Settings, Machines)', again: 'Try again once the person has connected it.' },
    { what: 'away after a failed attempt', down: { attempt: 'the attempt to connect it just now failed: ssh refused.' }, why: 'not reachable right now; the attempt to connect it just now failed: ssh refused', phrase: 'is not reachable right now; the attempt to connect it just now failed: ssh refused', again: 'Try again once its link is back.' },
    { what: 'away', down: {}, why: 'not reachable right now', phrase: 'is not reachable right now', again: 'Try again once its link is back.' },
  ])('says of a computer that is $what what a call, a look-up and the list of its mini apps cannot do, by the one reason its link is down (#3462)', async ({ down, why, phrase, again }) => {
    const box = { id: 'm1', name: 'Box', reachable: true, down, answersApps: true, call: async () => offered }
    const linked = new LinkedMiniapps()
    linked.peers.set(miniappsPeers({ machines: { get: () => box, all: () => [box] } }))
    await linked.refresh(H1)
    box.reachable = false
    expect((await linked.call(H1, board, 'peek', {})).error).toBe(`Box ${phrase}, so Board on Box was not called; nothing ran. ${again}`)
    expect(await linked.runStatus(H1, board, 'run_1')).toEqual({ notLookedUp: `Box ${phrase}, so run run_1 cannot be looked up; it has not been reported finished. ${again}` })
    expect(await linked.refresh(H1)).toEqual({ away: [{ name: 'Box', why }] })
    expect(linked.infos(H1).map((a) => a.error)).toEqual([`Box ${phrase}`])
  })

  it('never starts a call whose cancel overtook it', async () => {
    const { machine, hub, access } = await world()
    await access.refreshLinked(H1)
    const link = hub.links.get('m1')!
    await link.call('host.appCancel', { call: 'c-1' })
    const r = await link.call('host.appCall', { call: 'c-1', session: H1, projectId: 'p-remote', appId: 'board', tool: 'peek', args: {}, waitMs: 1_000 })
    expect(r).toMatchObject({ status: 'cancelled' })
    expect(machine.apps!.rt.runs({ projectId: 'p-remote', appId: 'board' })).toEqual([])
  })

})

describe('a session whose mail was refused while its computer was away hears once that it is back (#2891)', () => {
  const host = { id: 'm1', name: 'Box' }
  const rig = () => {
    const linked = new LinkedMiniapps()
    const told: [string, string][] = []
    linked.tell.set((id, body) => void told.push([id, body]))
    return { linked, told }
  }

  it('names each recipient once, and says it once', () => {
    const { linked, told } = rig()
    linked.mailedAway(host, 's1', '"w1" (m1.a1a1a1a1)')
    linked.mailedAway(host, 's1', '"w2" (m1.b2b2b2b2)')
    linked.mailedAway(host, 's1', '"w1" (m1.a1a1a1a1)')
    linked.mailedAway(host, 's2', '"w1" (m1.a1a1a1a1)')
    linked.back('m1')
    linked.back('m1')
    expect(told).toEqual([
      ['s1', 'Box is reachable again; your mail to "w1" (m1.a1a1a1a1) and "w2" (m1.b2b2b2b2) was not sent. Send it again if needed.'],
      ['s2', 'Box is reachable again; your mail to "w1" (m1.a1a1a1a1) was not sent. Send it again if needed.'],
    ])
  })

  it('tells an archived or deleted session nothing', () => {
    const { linked, told } = rig()
    linked.mailedAway(host, 's1', '"w1" (m1.a1a1a1a1)')
    linked.forget('s1')
    linked.back('m1')
    expect(told).toEqual([])
  })
})

describe('a session whose app call was refused while its host was away hears once that the host is back', () => {
  const app = (appId: string) => ({ projectId: 'p', project: 'proj', appId, name: appId, description: '', tools: [], root: true })
  function rig() {
    const told: [string, string][] = []
    let up = true
    let answers = true
    let tools: LinkedTool[] | null = []
    const peer = (id: string, name: string) => ({
      id, name, gives: false,
      get reachable() { return up },
      get answers() { return answers },
      call: async () => ({ apps: [{ ...app('board'), tools }, app('notes')] }),
    })
    const linked = new LinkedMiniapps()
    linked.peers.set({ machines: () => [peer('m1', 'Box'), peer('m2', 'Other box')], startedBy: () => null })
    linked.tell.set((id, body) => void told.push([id, body]))
    const ref = (appId: string, host = 'm1') => ({ projectId: `${host}.p`, appId })
    return { linked, told, ref, away: (v: boolean) => void (up = !v), older: (v: boolean) => void (answers = !v), unlisted: () => void (tools = null) }
  }
  afterEach(() => vi.restoreAllMocks())

  it('names each app once, per session, however long ago it was refused, and only once (#2891)', async () => {
    const { linked, told, ref, away } = rig()
    for (const s of ['s1', 's2', 's3', 's4']) await linked.refresh(s)
    away(true)
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    await linked.call('s3', ref('board'), 'peek', {}, { name: 'board' })
    now.mockReturnValue(1_000_001)
    await linked.call('s4', ref('notes'), 'peek', {}, { name: 'notes' })
    now.mockReturnValue(1_000_000 + LONG_AGO_MS)
    for (const appId of ['board', 'notes', 'board']) expect((await linked.call('s1', ref(appId), 'peek', {}, { name: appId })).error).toMatch(/Box is not reachable.*nothing ran/)
    await linked.call('s2', ref('board', 'm2'), 'peek', {}, { name: 'board' })
    now.mockReturnValue(1_000_001 + LONG_AGO_MS)
    away(false)
    linked.back('m1')
    expect(told).toEqual([
      ['s3', 'Box is reachable again; board was not called while it was away. Call it again if it is still needed.'],
      ['s4', 'Box is reachable again; notes was not called while it was away. Call it again if it is still needed.'],
      ['s1', 'Box is reachable again; board and notes were not called while it was away. Call them again if they are still needed.'],
    ])
    linked.back('m1')
    expect(told).toHaveLength(3)
    linked.back('m2')
    expect(told.at(-1)).toEqual(['s2', 'Other box is reachable again; board was not called while it was away. Call it again if it is still needed.'])
  })

  it('tells nothing while the host is still away or answers no app calls on this connection, and keeps the call for when it can', async () => {
    const { linked, told, ref, away, older } = rig()
    await linked.refresh('s1')
    away(true)
    await linked.call('s1', ref('board'), 'peek', {}, { name: 'board' })
    linked.back('m1')
    expect(told).toEqual([])
    away(false)
    older(true)
    linked.back('m1')
    expect(told).toEqual([])
    older(false)
    linked.back('m1')
    expect(told.map(([id]) => id)).toEqual(['s1'])
  })

  it('has no empty list for one whose tools are not known: it says so, or that its computer is away (#3630)', async () => {
    const { linked, ref, away, unlisted } = rig()
    unlisted()
    await expect(linked.tools('s1', ref('board'))).rejects.toThrow('its computer gave no list')
    away(true)
    await expect(linked.tools('s1', ref('board'))).rejects.toThrow(/could not be asked for its mini apps \(.+\)$/)
  })

  it("tells nothing of a call of a tool not in the session's list, which would not run there either, but tells of one when it has no list yet", async () => {
    const { linked, told, ref, away, unlisted } = rig()
    await linked.refresh('s1')
    away(true)
    await linked.call('s1', ref('board'), 'peek', {}, { name: 'board', notListed: true })
    away(false)
    linked.back('m1')
    expect(told).toEqual([])
    unlisted()
    await linked.refresh('s1')
    away(true)
    await linked.call('s1', ref('board'), 'peek', {}, { name: 'board', notListed: true })
    away(false)
    linked.back('m1')
    expect(told.map(([id]) => id)).toEqual(['s1'])
  })

  it('tells nothing of an app the session called again once the host was back', async () => {
    const { linked, told, ref, away } = rig()
    await linked.refresh('s1')
    away(true)
    for (const appId of ['board', 'notes']) await linked.call('s1', ref(appId), 'peek', {}, { name: appId })
    away(false)
    await linked.call('s1', ref('board'), 'peek', {}, { name: 'board' })
    linked.back('m1')
    expect(told).toEqual([['s1', 'Box is reachable again; notes was not called while it was away. Call it again if it is still needed.']])
  })

  it('tells nothing of a deleted session', async () => {
    const { linked, told, ref, away } = rig()
    await linked.refresh('s1')
    away(true)
    await linked.call('s1', ref('board'), 'peek', {}, { name: 'board' })
    linked.forget('s1')
    away(false)
    linked.back('m1')
    expect(told).toEqual([])
  })
})
