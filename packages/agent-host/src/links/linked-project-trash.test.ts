import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCleanups } from './links-world.test-helpers.js'
import { hubHost, machineHost } from './reverse-link.test-helpers.js'
import { RemoteClient } from './remote-client.js'
import { isObj } from '../kernel/json-value.js'
import { realOs } from '../os/real.js'
import { eventually } from '../../../../tooling/test-timing.js'

afterEach(() => {
  vi.restoreAllMocks()
  return runCleanups()
})

const WINDOW = { client: 1, rights: 'full', window: true } as const

async function rig() {
  const machine = await machineHost()
  const hub = await hubHost(machine.port)
  await eventually(() => hub.machine().status === 'connected')
  const folder = machine.mgr.projects.registry.projectRow('p-remote')!.path
  const trashed = vi.spyOn(machine.mgr.projects.deletion, 'trashFolder').mockResolvedValue({ folder: 'trashed' })
  return { machine, hub, folder, trashed }
}

describe("deleting a linked machine's project can move its folder to that machine's trash (#2874)", () => {
  it('learns that the machine can, and has it move the folder after the project is deleted there', async () => {
    const { machine, hub, folder, trashed } = await rig()
    await eventually(() => hub.machine().trashesFolders === true)
    expect(await hub.router.handle('projects.delete', { projectId: 'm1.p-remote', deleteFiles: true }, WINDOW)).toEqual({ ok: true, folder: 'trashed' })
    expect(trashed.mock.calls).toEqual([[folder]])
    expect(machine.store.projects.listProjects().map((p) => p.id)).toEqual([])
  })

  it('says the folder stayed, and why, when the machine could not move it', async () => {
    const { hub, trashed } = await rig()
    trashed.mockResolvedValue({ folder: 'stayed', reason: 'something there still holds it' })
    expect(await hub.router.handle('projects.delete', { projectId: 'm1.p-remote', deleteFiles: true }, WINDOW)).toEqual({ ok: true, folder: 'stayed', reason: 'something there still holds it' })
  })

  it('leaves the folder alone when the delete does not ask', async () => {
    const { hub, folder, trashed } = await rig()
    expect(await hub.router.handle('projects.delete', { projectId: 'm1.p-remote' }, WINDOW)).toEqual({ ok: true })
    expect([trashed.mock.calls, realOs().files.existsSync(folder)]).toEqual([[], true])
  })

  it('holds the delete of a machine that is away and keeps its folder, saying so', async () => {
    const { machine, hub, trashed } = await rig()
    await machine.server.close()
    await eventually(() => !hub.links.get('m1')!.reachable)
    expect(await hub.router.handle('projects.delete', { projectId: 'm1.p-remote', deleteFiles: true }, WINDOW)).toEqual({ ok: true, folder: 'stayed', reason: 'it is not connected' })
    await machine.bounce()
    await eventually(() => machine.store.projects.listProjects().length === 0)
    expect(trashed.mock.calls).toEqual([])
  })

  it('offers the folder move only for a machine that says it can, none for a build that says nothing', async () => {
    const call = RemoteClient.prototype.call
    let older = true
    let olderOffers = 0
    vi.spyOn(RemoteClient.prototype, 'call').mockImplementation(async function (this: RemoteClient, method, params, timeoutMs, signal) {
      const answer = await call.call(this, method, params, timeoutMs, signal)
      if (method !== 'host.hubOffer' || !isObj(answer) || !older) return answer
      olderOffers++
      const { trash: _trash, ...rest } = answer
      return rest
    })
    const said = async () => {
      const machine = await machineHost()
      const hub = await hubHost(machine.port)
      await eventually(() => hub.machine().status === 'connected')
      await hub.links.get('m1')!.offerAnswered()
      return hub.machine().trashesFolders ?? false
    }
    const olderSaid = await said()
    older = false
    expect([olderOffers > 0, olderSaid, await said()]).toEqual([true, false, true])
  })
})
