import { afterEach, describe, expect, it } from 'vitest'
import { LinkedAppCallParams } from '@cc/protocol'
import * as kit from '../miniapps/runtime/test-helpers.js'
import { appAddress, sessionAddress } from '../kernel/address.js'
import { qualify } from './machine-ids.js'
import { runCleanups } from './links-world.test-helpers.js'
import { hubHost, machineHost, W1, W2, W3, H1, remoteChild } from './reverse-link.test-helpers.js'
import { miniappsPeers, linkedNotices } from '../miniapps/miniapps.test-helpers.js'
import type { AppsPeer } from './linked-hubs.js'
import { rpcError } from '../kernel/rpc-error.js'
import { recordStartingHub } from './starting-hub.js'
import { SLOW, eventually } from '../../../../tooling/test-timing.js'

afterEach(runCleanups)

const text = (r: { content: unknown[] }) => r.content.map((c) => (c as { text?: string }).text ?? '').join('\n')

const child = remoteChild('w1')

async function world(o: { hubApps?: boolean; mail?: true } = {}) {
  const machine = await machineHost({ sessions: ['w1', 'w2', 'w3'], apps: true, ...(o.mail ? { mail: o.mail } : {}) })
  machine.apps!.plant(kit, 'p-remote', 'board')
  const hub = await hubHost(machine.port, { ...(o.hubApps !== false ? { apps: true } : {}), ...(o.mail ? { mail: o.mail } : {}), children: [child] })
  await hub.mgr.projects.registry.setProjectTrusted('p-hub', true)
  hub.apps?.plant(kit, 'p-hub', 'board')
  await eventually(() => hub.machine().status === 'connected')
  if (o.hubApps !== false) await eventually(() => machine.hubs.appsPeer(hub.id)?.answers === true)
  const apps = o.hubApps !== false
  recordStartingHub(machine.store.settings, W1, { id: hub.id, name: hub.name, apps })
  recordStartingHub(machine.store.settings, W2, { id: hub.id, name: hub.name, apps })
  const attach = (id: string) => machine.mgr.apps.sessionAppsHub()!.attach({ id, kind: 'worker', projectId: 'p-remote' })
  return { machine, hub, attach }
}

type World = Awaited<ReturnType<typeof world>>

function watchHubCalls(machine: World['machine'], holdFrom: number) {
  const real = miniappsPeers({ hubs: machine.hubs, settings: machine.store.settings })
  const sent: LinkedAppCallParams[] = []
  let reached = () => {}
  const held = new Promise<void>((resolve) => (reached = resolve))
  let settled = () => {}
  const ended = new Promise<void>((resolve) => (settled = resolve))
  const watched = (link: AppsPeer): AppsPeer => ({
    ...link,
    call: (method, params, timeoutMs) => {
      if (method !== 'appCall') return link.call(method, params, timeoutMs)
      const p = LinkedAppCallParams.parse(params)
      sent.push(p)
      if (p.tool !== 'hold' || sent.filter((s) => s.tool === 'hold').length < holdFrom) return link.call(method, params, timeoutMs)
      reached()
      const answer = link.call(method, { ...p, waitMs: 600_000 }, timeoutMs)
      void answer.catch(() => {}).then(settled)
      return answer
    },
  })
  machine.apps!.linked.peers.set({
    machines: real.machines,
    startedBy: (id) => {
      const s = real.startedBy(id)
      return s?.link ? { ...s, link: watched(s.link) } : s
    },
  })
  return { sent, held, ended }
}

const boardRuns = (host: { apps: { rt: { runs(q: { projectId: string; appId: string }): { tool: string; status: string; callerSessionId: string | null }[] } } | null }, projectId: string) =>
  host.apps!.rt.runs({ projectId, appId: 'board' })

describe("a started agent uses its parent project's apps on the hub (#1938)", () => {
  it("is given the hub's app under the name its checkout's copy had, from its first count, and it runs on the hub under the agent's id there", async () => {
    const { machine, hub, attach } = await world()
    const live = attach(W1)
    expect(live.current().map((s) => s.server)).toEqual(['app-board'])
    const r = await live.call('app-board', 'peek', {})
    expect(text(r)).toBe('peeked')
    expect(live.current().map((s) => s.server)).toEqual(['app-board'])
    expect(boardRuns(hub, 'p-hub')).toMatchObject([{ tool: 'peek', status: 'ok', callerSessionId: `m1.${W1}` }])
    expect(boardRuns(machine, 'p-remote')).toEqual([])
    expect(machine.apps!.rt.list().find((a) => a.appId === 'board')?.status).not.toBe('running')
    const key = { id: W1, kind: 'worker' as const, projectId: 'p-remote' }
    expect(machine.mgr.apps.sessionAppsHub()!.reach(key, { projectId: 'p-remote', appId: 'board' })).toEqual({ reachable: false, reason: 'unavailable' })
  })

  it('never runs the copy for a session the hub has no record of starting: the hub lists it nothing, and that is the answer', async () => {
    const { machine, hub, attach } = await world()
    const r = await attach(W2).call('app-board', 'peek', {})
    expect(r.isError).toBe(true)
    expect(text(r)).toMatch(/Hub mac does not offer board to this session now.*copy of board is not used.*Nothing ran/)
    await expect(attach(W2).tools('app-board')).rejects.toThrow('Hub mac does not offer board to this session now')
    expect(boardRuns(hub, 'p-hub')).toEqual([])
    expect(boardRuns(machine, 'p-remote')).toEqual([])
    expect(await machine.hubs.appsPeer(hub.id)!.call('apps', { session: W2 }, 5_000)).toEqual({ apps: [] })
  })

  it.each([
    [
      'its project there is no longer trusted',
      async (hub: World['hub']) => {
        await hub.mgr.projects.registry.setProjectTrusted('p-hub', false)
        hub.apps!.rt.refresh()
      },
    ],
    ['the session that started it is archived', (hub: World['hub']) => hub.mgr.archive.trash.trashSession(H1)],
  ])('never falls back to the copy once the hub stops listing its app (%s)', async (_why, withdraw) => {
    const { machine, hub, attach } = await world()
    const live = attach(W1)
    expect(text(await live.call('app-board', 'peek', {}))).toBe('peeked')
    await withdraw(hub)
    await machine.apps!.linked.refresh(W1)
    expect(live.current().map((s) => s.server)).toEqual(['app-board'])
    const r = await live.call('app-board', 'peek', {})
    expect(r.isError).toBe(true)
    expect(text(r)).toMatch(/does not offer board to this session now.*Nothing ran/)
    expect(boardRuns(machine, 'p-remote')).toEqual([])
    expect(boardRuns(hub, 'p-hub')).toHaveLength(1)
  })

  it('tells the agent in its mail, once the hub offers again, that its call while the hub was away did not run', async () => {
    const { machine, hub, attach } = await world({ mail: true })
    const live = attach(W1)
    expect(text(await live.call('app-board', 'peek', {}))).toBe('peeked')
    await machine.bounce(undefined, async () => {
      await eventually(() => machine.hubs.appsPeer(hub.id)?.reachable === false)
      expect(text(await live.call('app-board', 'peek', {}))).toMatch(/Hub mac is not reachable.*nothing ran/)
    })
    const mail = () => machine.store.mailbox.messages.feedOf(sessionAddress(machine.id, W1), { limit: 10 }).map((m) => m.body)
    await eventually(() => mail().some((b) => b.includes('reachable again')))
    expect(mail().filter((b) => b.includes('reachable again'))).toEqual(['Hub mac is reachable again; board was not called while it was away. Call it again if it is still needed.'])
    expect(boardRuns(hub, 'p-hub')).toHaveLength(1)
  })

  it('tells a session whose mail was refused while the hub was away, once the hub offers again, with its app call in the same line (#2891)', async () => {
    const { machine, hub, attach } = await world({ mail: true })
    const live = attach(W1)
    expect(text(await live.call('app-board', 'peek', {}))).toBe('peeked')
    const label = machine.hubs.mailHubs()[0]!.label
    const mailTool = (to: string) => machine.mgr.assistantSlot.runCentraluTool(W1, 'mail', { action: 'send', args: { to, text: 'are you there?', kind: 'note' } })
    await machine.bounce(undefined, async () => {
      await eventually(() => machine.hubs.appsPeer(hub.id)?.reachable === false)
      expect((await mailTool(`${label}.${H1.slice(0, 8)}`)).text).toMatch(/^Not sent: Hub mac is not reachable/)
      expect(text(await live.call('app-board', 'peek', {}))).toMatch(/Hub mac is not reachable.*nothing ran/)
    })
    const mail = () => machine.store.mailbox.messages.feedOf(sessionAddress(machine.id, W1), { limit: 10 }).map((m) => m.body).filter((b) => b.includes('reachable again'))
    await eventually(() => mail().length > 0)
    expect(mail()).toEqual([`Hub mac is reachable again; your mail to "a session on Hub mac" (${label}.${H1.slice(0, 8)}) was not sent and board was not called. Retry if needed.`])
  })

  it("delivers the hub's app's notice to the agent that uses it, and to no other session there", async () => {
    const { machine, hub, attach } = await world({ mail: true })
    await attach(W1).call('app-board', 'peek', {})
    const notice = linkedNotices({ machines: hub.links })
    await notice(`m1.${W1}`, 'the queue moved', { appId: 'board', projectId: 'p-hub', name: 'Board' })
    const feed = (id: string) => machine.store.mailbox.messages.feedOf(sessionAddress(machine.id, id), { limit: 10 })
    await eventually(() => feed(W1).length === 1)
    expect(feed(W1)[0]).toMatchObject({ sender: appAddress(machine.id, qualify(hub.id, 'p-hub'), 'board'), body: 'the queue moved', needsReply: false })
    await expect(notice(`m1.${W2}`, 'not yours', { appId: 'board', projectId: 'p-hub', name: 'Board' })!).rejects.toThrow('does not use this mini app')
    expect(feed(W2)).toEqual([])
  })

  it.each([true, false])('after a restart, before its hub offers again, answers that the hub is away and never runs the copy (used before: %s)', async (usedBefore) => {
    const { machine, hub, attach } = await world()
    if (usedBefore) expect(text(await attach(W1).call('app-board', 'peek', {}))).toBe('peeked')
    machine.apps!.linked.forget(W1)
    const told: [string, string][] = []
    const hubLink: { now?: AppsPeer } = {}
    machine.apps!.linked.peers.set({ machines: () => [], startedBy: () => ({ hub: { id: hub.id, name: hub.name }, link: hubLink.now }) })
    machine.apps!.linked.tell.set((id, body) => void told.push([id, body]))
    const live = attach(W1)
    expect(live.current().map((s) => s.server)).toEqual(['app-board'])
    const r = await live.call('app-board', 'peek', {})
    expect(r.isError).toBe(true)
    expect(text(r)).toMatch(/Hub mac is not reachable.*nothing ran.*copy of board is not used/)
    expect(boardRuns(machine, 'p-remote')).toEqual([])
    machine.apps!.linked.back(hub.id)
    expect(told).toEqual([])
    hubLink.now = { id: hub.id, name: hub.name, reachable: true, answers: true, gives: true, call: () => Promise.reject(new Error('unused')) }
    machine.apps!.linked.back(hub.id)
    expect(told).toEqual([[W1, 'Hub mac is reachable again; board was not called while it was away. Call it again if it is still needed.']])
  })

  it('tells nothing when its hub offers again of an app that hub withheld while reachable: it was never away', async () => {
    const { machine, hub, attach } = await world()
    const told: [string, string][] = []
    machine.apps!.linked.peers.set(miniappsPeers({ hubs: machine.hubs, settings: machine.store.settings }))
    machine.apps!.linked.tell.set((id, body) => void told.push([id, body]))
    const r = await attach(W2).call('app-board', 'peek', {})
    expect(text(r)).toMatch(/Hub mac does not offer board to this session now/)
    machine.apps!.linked.back(hub.id)
    expect(told).toEqual([])
  })

  it("answers that the hub did not answer in time when it is linked but its list does not come, and never runs the copy", async () => {
    const { machine, hub, attach } = await world()
    machine.apps!.linked.forget(W1)
    const link = { id: hub.id, name: hub.name, reachable: true, answers: true, gives: true, call: () => Promise.reject(rpcError('timed out', 'internal', { data: { reason: 'no_answer', within: 4000 } })) }
    machine.apps!.linked.peers.set({ machines: () => [], startedBy: () => ({ hub: { id: hub.id, name: hub.name, apps: true }, link }) })
    const r = await attach(W1).call('app-board', 'peek', {})
    expect(r.isError).toBe(true)
    expect(text(r)).toMatch(/Hub mac could not be asked for its mini apps \(did not answer within 4 seconds\).*nothing ran.*copy of board is not used/)
    expect(text(r)).not.toMatch(/does not offer|not be trusted|may be gone/)
    expect(boardRuns(machine, 'p-remote')).toEqual([])
    expect(boardRuns(hub, 'p-hub')).toEqual([])
  })

  it.each([
    ['recorded as offering no mini apps', 'runs', JSON.stringify({ id: 'HUB', name: 'Hub mac', apps: false })],
    ['recorded by a build from before `apps`', 'is withheld', JSON.stringify({ id: 'HUB', name: 'Hub mac' })],
  ] as const)('after a restart, its hub away and %s: the copy %s', async (_, then, record) => {
    const { machine, hub, attach } = await world()
    machine.apps!.linked.forget(W1)
    machine.store.settings.setAppSetting(`started_from_hub_by:${W1}`, record.replace('HUB', hub.id))
    machine.apps!.linked.peers.set(miniappsPeers({ settings: machine.store.settings }))
    const r = await attach(W1).call('app-board', 'peek', {})
    if (then === 'runs') {
      expect(text(r)).toBe('peeked')
      expect(boardRuns(machine, 'p-remote')).toMatchObject([{ tool: 'peek', callerSessionId: W1 }])
    } else {
      expect(r.isError).toBe(true)
      expect(text(r)).toMatch(/Hub mac is not reachable.*nothing ran.*copy of board is not used/)
      expect(boardRuns(machine, 'p-remote')).toEqual([])
    }
    expect(boardRuns(hub, 'p-hub')).toEqual([])
  })

  it("an ordinary session runs the checkout's copy until it is off on this computer; the started agent uses the hub's either way", async () => {
    const { machine, hub, attach } = await world()
    expect(text(await attach(W3).call('app-board', 'peek', {}))).toBe('peeked')
    expect(boardRuns(machine, 'p-remote')).toMatchObject([{ tool: 'peek', status: 'ok', callerSessionId: W3 }])
    machine.apps!.usedIn.setOff({ projectId: 'p-remote', appId: 'board', root: true }, true)
    const other = attach(W3)
    expect(other.current()).toEqual([])
    const r = await other.call('app-board', 'peek', {})
    expect(r.isError).toBe(true)
    expect(boardRuns(machine, 'p-remote')).toHaveLength(1)
    const started = attach(W1)
    expect(started.current().map((s) => s.server)).toEqual(['app-board'])
    expect(text(await started.call('app-board', 'peek', {}))).toBe('peeked')
    expect(boardRuns(hub, 'p-hub')).toMatchObject([{ tool: 'peek', status: 'ok', callerSessionId: `m1.${W1}` }])
    expect(boardRuns(machine, 'p-remote')).toHaveLength(1)
    expect(machine.apps!.rt.list().find((a) => a.appId === 'board')).toMatchObject({ status: 'stopped', off: true })
  })

  it('keeps its checkout copy when the hub that started it does not offer apps, and never calls it', async () => {
    const { machine, hub, attach } = await world({ hubApps: false })
    const live = attach(W1)
    expect(live.current().map((s) => s.server)).toEqual(['app-board'])
    expect(text(await live.call('app-board', 'peek', {}))).toBe('peeked')
    expect(boardRuns(machine, 'p-remote')).toMatchObject([{ tool: 'peek', callerSessionId: W1 }])
    expect(hub.apps).toBeNull()
  })

  it.each([
    { when: 'after its first answer, its run id known', holdFrom: 2, told: false },
    { when: 'before its first answer, its run id not known', holdFrom: 1, told: false },
    { when: 'after the agent was told it is still running', holdFrom: 2, told: true },
  ])("a link lost mid-call ($when) is answered as maybe done, nothing is resent, and a known run id's run_status gives the hub's result", async ({ holdFrom, told }) => {
    const { machine, hub, attach } = await world()
    const live = attach(W1)
    const { sent, held, ended } = watchHubCalls(machine, holdFrom)
    const calling = live.call('app-board', 'hold', {}, told ? { waitMs: 3_000 * SLOW } : {})
    await held
    await eventually(() => boardRuns(hub, 'p-hub').some((r) => r.tool === 'hold' && r.status === 'running'))
    const runId = hub.apps!.rt.runs({ projectId: 'p-hub', appId: 'board' })[0]!.id
    const early = told ? await calling : null
    if (early) expect(early.structuredContent).toMatchObject({ runId, status: 'running' })
    let lost!: Awaited<typeof calling>
    await machine.bounce(undefined, async () => {
      await ended
      lost = await calling
    })
    if (!told) {
      expect(lost.isError).toBe(true)
      expect(text(lost).match(/may or may not/g)).toEqual(['may or may not'])
      expect(text(lost)).toContain('The link to Hub mac was lost during the call, so App board on Hub mac may or may not have done this.')
      const status = `miniapp(action="call", args={miniapp: "board", tool: "run_status", input: {"run_id":"${runId}"}})`
      if (holdFrom === 2) expect(text(lost)).toContain(`Do not call it again: once the link is back, ${status} gives its result.`)
      else expect(text(lost)).toContain('Its run id there is not known: check what it did before calling it again.')
    }

    await eventually(() => machine.hubs.appsPeer(hub.id)?.reachable === true)
    hub.apps!.open('board')
    await eventually(() => boardRuns(hub, 'p-hub')[0]?.status === 'ok')
    if (holdFrom === 2) expect(text(await live.call('app-board', 'run_status', { run_id: runId }))).toContain('released')
    const holds = sent.filter((p) => p.tool === 'hold')
    expect(holds).toHaveLength(holdFrom)
    expect(new Set(holds.map((p) => p.call)).size).toBe(1)
    expect(boardRuns(hub, 'p-hub').filter((r) => r.tool === 'hold')).toHaveLength(1)
  })
})
