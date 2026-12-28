import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { Store } from '../dev-services/store.js'
import { testHost } from '../test-host.js'
import type { StartOpts } from '../sessions/port.js'
import { scriptedAdapters } from './scripted-agent.test-helpers.js'
import { folder, runCleanups, seedSession } from './links-world.test-helpers.js'
import { SLOW, eventually } from '../../../../tooling/test-timing.js'
import { hubSelfId } from './self-id.js'
import { sessionAddress } from '../kernel/address.js'
import { remoteHost, hubHost, ui, lineFor, status } from './linked-pair.test-helpers.js'

afterEach(runCleanups)

describe('start_agent starts a child on a linked machine (#1038)', { timeout: 30_000 * SLOW }, () => {
  function checkout(url: string | null): string {
    const dir = folder()
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' })
    git('init', '-q')
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'first')
    if (url) git('remote', 'add', 'origin', url)
    return dir
  }

  async function rig(o: { remote?: { immediate?: boolean; queueBehind?: boolean; holdNext?: boolean; without?: readonly string[]; onCall?: (method: string) => void } } = {}) {
    const remoteStore = new Store()
    remoteStore.projects.addProject({ id: 'p-other', path: checkout('git@github.com:me/other.git'), name: 'other' })
    remoteStore.projects.addProject({ id: 'p-app', path: checkout('git@GitHub.com:me/app.git'), name: 'app-checkout', trusted: true })
    const remote = await remoteHost(0, remoteStore, { mail: true, ...o.remote })
    const hubStore = new Store()
    const hubFolder = checkout('https://github.com/me/app')
    hubStore.projects.addProject({ id: 'p-hub', path: hubFolder, name: 'app' })
    remote.mgr.projects.creation.clonePlace = async (_git, into) => void execFileSync('git', ['clone', '-q', '--', hubFolder, into], { stdio: 'ignore' })
    seedSession(hubStore, 'p-hub', 'h1', 'worker', 'ext-h1')
    const hub = await hubHost(() => lineFor(remote.port), hubStore, true, {}, { mail: true })
    await hub.mgr.projects.registry.setProjectTrusted('p-hub', true)
    await eventually(() => status(hub) === 'connected' && hub.links.get('m1')?.takesMail === true)
    const card = () => hub.mgr.table.listSessions().find((s) => s.id === 'h1')?.pendingApproval
    const records = () => JSON.parse(hub.store.settings.appSetting('remote_agents') ?? '[]') as { sessionId: string; callerId: string }[]
    const start = async (opts: Partial<StartOpts> = {}): Promise<{ ok: true; sessionId: string; notice?: string } | { ok: false; error: string }> => {
      const r = await hub.mgr.sessions.start('h1', { task: 'say hello', machine: 'Remote box', ...opts })
      if (r.state === 'refused') return { ok: false, error: r.text }
      return { ok: true, sessionId: r.session.id, ...(r.note ? { notice: r.note } : {}) }
    }
    const agent = (sessionId: string) => hub.mgr.assistantSlot.runCentraluTool('h1', 'sessions', { action: 'archive', args: { sessionId } })
    const taskOf = (id: string) => remoteStore.mailbox.messages.feedOf(sessionAddress(hubSelfId(remoteStore), id), { limit: 10 }).find((m) => m.needsReply)
    const projectOf = (sessionId: string) => remote.mgr.table.listSessions().find((s) => `m1.${s.id}` === sessionId)?.projectId
    return { remote, remoteStore, hub, hubFolder, card, start, agent, records, taskOf, projectOf }
  }

  it('makes a new place there of the project here, never the checkout with the same origin, and sends it no token', async () => {
    const { remote, remoteStore, hub, hubFolder, start, projectOf } = await rig()
    const sent: string[] = []
    const local = remote.mgr.projects.creation.clonePlace
    remote.mgr.projects.creation.clonePlace = async (git, into, cwd) => (sent.push(git), local(git, into, cwd))
    execFileSync('git', ['-C', hubFolder, 'remote', 'set-url', 'origin', 'https://someone:ghp_secret123@github.com/me/app.git'], { stdio: 'ignore' })
    const r = await start()
    if (!r.ok) throw new Error(r.error)
    expect(sent).toEqual(['https://github.com/me/app.git'])
    expect(JSON.stringify(r)).not.toMatch(/ghp_secret123|someone/)
    expect(r.notice).toContain('its worktree is a new clone of github.com/me/app, branch centralu/say-hello-')
    expect(r.notice).toContain('commits not pushed from this computer are not in it')
    const place = projectOf(r.sessionId)
    expect(['p-app', 'p-other']).not.toContain(place)
    expect((await remote.mgr.projects.registry.listProjects()).find((p) => p.id === place)).toMatchObject({ name: 'app', trusted: true, placeOf: { hubId: hubSelfId(hub.store), projectId: 'p-hub' } })
    expect(remoteStore.projects.listProjects()).toHaveLength(3)
  })

  it('refuses a project here it cannot clone or that is not trusted, and a machine that is not linked', async () => {
    const { remoteStore, hub, hubFolder, start, card } = await rig()
    await hub.mgr.projects.registry.setProjectTrusted('p-hub', false)
    await hub.mgr.sessionSettings.updateSettings('h1', { permissionPreset: 'auto' })
    expect(await start()).toMatchObject({ ok: false, error: expect.stringContaining('"app" is not trusted') })
    expect(card()).toBeFalsy()
    expect(remoteStore.projects.listProjects()).toHaveLength(2)
    await hub.mgr.projects.registry.setProjectTrusted('p-hub', true)
    await hub.mgr.sessionSettings.updateSettings('h1', { permissionPreset: 'ask' })
    expect(await start()).toMatchObject({ ok: true })
    expect(remoteStore.projects.listProjects()).toHaveLength(3)
    execFileSync('git', ['-C', hubFolder, 'remote', 'set-url', 'origin', '/srv/git/app.git'], { stdio: 'ignore' })
    expect(await start()).toEqual({ ok: false, error: expect.stringContaining('This project has a local folder as its origin remote, so Remote box has nothing to clone it from') })
    execFileSync('git', ['-C', hubFolder, 'remote', 'remove', 'origin'], { stdio: 'ignore' })
    expect(await start()).toEqual({ ok: false, error: expect.stringContaining('This project has no origin remote') })
    expect(await start({ machine: 'nowhere' })).toMatchObject({ ok: false, error: expect.stringContaining('No linked machine is called "nowhere"') })
    expect(card()).toBeFalsy()
    expect(remoteStore.projects.listProjects()).toHaveLength(3)
  })

  describe("an auto caller's child there (#1273)", () => {
    const unasked = async (start: Awaited<ReturnType<typeof rig>>['start'], card: () => unknown, opts: Partial<StartOpts> = {}) => {
      const r = await start({ lsp: true, ...opts })
      return card() ? { ok: false as const, error: 'a card was raised' } : r
    }

    it('runs it under auto there, starts it without a card, and both machines show its preset', async () => {
      const { remote, hub, card, start } = await rig()
      await hub.mgr.sessionSettings.updateSettings('h1', { permissionPreset: 'auto' })
      const r = await unasked(start, card)
      expect(r).toMatchObject({ ok: true, notice: expect.stringContaining('it runs under auto on Remote box') })
      expect((r as { notice: string }).notice).toContain('lsp is not passed to another machine')
      if (!r.ok) return
      const id = r.sessionId.slice('m1.'.length)
      expect(remote.mgr.table.listSessions().find((s) => s.id === id)).toMatchObject({ permissionPreset: 'auto', startedFromHub: true })
      const u = await ui(hub.port)
      expect((await u.call('sessions.list')).find((s: { id: string }) => s.id === r.sessionId)).toMatchObject({ permissionPreset: 'auto', startedFromHub: true })
      await hub.mgr.sessionSettings.updateSettings('h1', { permissionPreset: 'ask' })
      const asked = await unasked(start, card, { task: 'once more' })
      if (!asked.ok) throw new Error(asked.error)
      expect(asked.notice ?? '').not.toContain('runs under')
      expect(remote.mgr.table.listSessions().find((s) => `m1.${s.id}` === asked.sessionId)).toMatchObject({ permissionPreset: 'ask', startedFromHub: true })
    })

    it("runs it under ask with no card where the machine's switch is off, and says why", async () => {
      const { remote, hub, card, start } = await rig()
      remote.mgr.preferences.store.setUiPreferences({ hubAuto: false })
      await hub.mgr.sessionSettings.updateSettings('h1', { permissionPreset: 'auto' })
      const r = await unasked(start, card)
      expect(r).toMatchObject({ ok: true, notice: expect.stringContaining('it runs under Ask on Remote box: that computer does not take auto') })
      if (!r.ok) return
      expect(remote.mgr.table.listSessions().find((s) => `m1.${s.id}` === r.sessionId)).toMatchObject({ permissionPreset: 'ask' })
    })

    it("reads and sets the machine's own switch from the hub, which the machine then keeps to", async () => {
      const { remote, hub, card, start } = await rig()
      const u = await ui(hub.port)
      expect(await u.call('machines.hubAuto', { machineId: 'm1' })).toEqual({ state: 'on' })
      expect(await u.call('machines.hubAuto', { machineId: 'm1', allowed: false })).toEqual({ state: 'off' })
      expect(remote.mgr.preferences.store.uiPreferences().hubAuto).toBe(false)
      await hub.mgr.sessionSettings.updateSettings('h1', { permissionPreset: 'auto' })
      const off = await unasked(start, card)
      if (!off.ok) throw new Error(off.error)
      expect(remote.mgr.table.listSessions().find((s) => `m1.${s.id}` === off.sessionId)).toMatchObject({ permissionPreset: 'ask' })
      expect(await u.call('machines.hubAuto', { machineId: 'm1', allowed: true })).toEqual({ state: 'on' })
      expect(remote.mgr.preferences.store.uiPreferences().hubAuto).toBe(true)
    })

    it('says a failure there in its own words, not as the link being down', async () => {
      const { hub } = await rig({
        remote: {
          onCall: (method) => {
            if (method === 'host.setHubAuto') throw new Error('the store is read-only')
          },
        },
      })
      const u = await ui(hub.port)
      await expect(u.call('machines.hubAuto', { machineId: 'm1', allowed: false })).rejects.toThrow(/did not answer for its "Allow auto from a linked computer": .*the store is read-only/)
      expect(await u.call('machines.hubAuto', { machineId: 'm1' })).toEqual({ state: 'on' })
    })

    it('starts nothing when the caller leaves auto while the machine makes its child', async () => {
      const { remote, hub, card, start } = await rig()
      await hub.mgr.sessionSettings.updateSettings('h1', { permissionPreset: 'auto' })
      const create = remote.mgr.starts.createSession.bind(remote.mgr.starts)
      vi.spyOn(remote.mgr.starts, 'createSession').mockImplementation(async (...a) => {
        void hub.mgr.sessionSettings.updateSettings('h1', { permissionPreset: 'ask' })
        return create(...a)
      })
      const r = await unasked(start, card)
      expect(r).toMatchObject({ ok: false, error: expect.stringContaining('this session now runs under ask, below the auto the session made there runs under') })
      expect(remote.mgr.table.listSessions().filter((s) => s.startedFromHub)).toEqual([])
      expect(await remote.store.trash.listTrash()).toHaveLength(1)
    })
  })

  it('starts it in its place on the branch its answer names, and says where that forked', async () => {
    const { remote, start, projectOf } = await rig()
    const r = await start({ worktree: true })
    if (!r.ok) throw new Error(r.error)
    const branch = /branch (\S+) from /.exec(r.notice ?? '')?.[1]
    expect(branch).toMatch(/^centralu\/say-hello-/)
    const path = (await remote.mgr.projects.registry.listProjects()).find((p) => p.id === projectOf(r.sessionId))!.path
    expect(execFileSync('git', ['-C', path, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim()).toBe(branch)
    const head = execFileSync('git', ['-C', path, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
    expect(r.notice).toContain(`branch ${branch} from `)
    expect(r.notice).toContain(` at ${head}`)
    expect(remote.mgr.table.listSessions().find((s) => `m1.${s.id}` === r.sessionId)?.worktree).toBeFalsy()
  })

  it('archives it on its machine as a local archive does, and its place goes there once nothing in it is unsaved', async () => {
    const { remote, start, agent, records, projectOf } = await rig()
    const r = await start()
    if (!r.ok) throw new Error(r.error)
    const place = projectOf(r.sessionId)
    const { path, placeOf } = (await remote.mgr.projects.registry.listProjects()).find((p) => p.id === place)!
    expect(placeOf).toMatchObject({ projectId: 'p-hub' })
    expect((await agent(r.sessionId)).text).toMatch(/^Archived /)
    expect([remote.mgr.table.listSessions().some((s) => `m1.${s.id}` === r.sessionId), records()]).toEqual([false, []])
    await eventually(async () => !existsSync(path) && !(await remote.mgr.projects.registry.listProjects()).some((p) => p.id === place))
  })

  it('reads the child it archived there by the id the archive answered with', async () => {
    const { start, agent, hub } = await rig()
    const r = await start()
    if (!r.ok) throw new Error(r.error)
    const next = /sessions\(action="read", args=\{sessionId: "([^"]+)"\}\) still reads it/.exec((await agent(r.sessionId)).text)?.[1]
    expect(next).toBe(`m1.${r.sessionId.slice('m1.'.length, 'm1.'.length + 8)}`)
    const read = await hub.mgr.assistantSlot.runCentraluTool('h1', 'sessions', { action: 'read', args: { sessionId: next } })
    expect(read.isError, read.text).toBeFalsy()
    expect(read.text.split('\n')[0]).toBe(`"say hello" (${next}), archived:`)
  })

  it('refuses it, saying what to do instead, when the person starred it on its machine, and nothing moves', async () => {
    const { remote, start, agent, records } = await rig()
    const r = await start()
    if (!r.ok) throw new Error(r.error)
    const id = r.sessionId.slice('m1.'.length)
    remote.mgr.archive.star(id, true)
    const refused = await agent(r.sessionId)
    expect(refused.text).toMatch(/^Not archived: ".+" \(m1\.[0-9a-f]{8}\) is starred by the person\.\nInstead: mail them, mail\(action="send"/)
    expect(refused.text).not.toContain('Unstar it to archive it')
    expect([remote.mgr.table.listSessions().some((s) => s.id === id), records().length]).toEqual([true, 1])
  })

  it("forgets a child deleted on its machine while the link was down, and a removed machine's child", async () => {
    const { remote, remoteStore, hub, hubFolder, start, records } = await rig()
    const begin = async (task: string) => {
      const r = await start({ task })
      if (!r.ok) throw new Error(r.error)
      return r.sessionId
    }
    const a = await begin('a question about the command')
    await remote.close()
    await eventually(() => status(hub) !== 'connected')
    const there = testHost(remoteStore, scriptedAdapters(), () => {})
    await there.archive.trash.trashSession(a.slice('m1.'.length))
    await there.tenure.disposeAll()
    const back = await remoteHost(remote.port, remoteStore, { mail: true })
    back.mgr.projects.creation.clonePlace = async (_git, into) => void execFileSync('git', ['clone', '-q', '--', hubFolder, into], { stdio: 'ignore' })
    await eventually(() => status(hub) === 'connected' && hub.links.get('m1')?.takesMail === true)
    await eventually(() => records().length === 0)
    await begin('a question about this one too')
    expect(records()).toHaveLength(1)
    await hub.links.remove('m1')
    await eventually(() => records().length === 0)
  })

  it("names the session that started it as the child's owner in the hub's rows and events, and keeps it once that session is archived (as a local child's)", async () => {
    const { hub, start, projectOf } = await rig()
    const u = await ui(hub.port)
    const r = await start({})
    if (!r.ok) throw new Error(r.error)
    const row = async () => (await u.call('sessions.list')).find((s: any) => s.id === r.sessionId)
    expect(await row()).toMatchObject({ askedBy: 'h1', projectId: `m1.${projectOf(r.sessionId)}`, machine: 'm1' })
    await eventually(() => u.events().some((e) => e.type === 'session_owner' && e.sessionId === r.sessionId && e.askedBy === 'h1'))
    await hub.mgr.archive.trash.trashSession('h1')
    expect(u.events().some((e) => e.type === 'session_owner' && e.sessionId === r.sessionId && e.askedBy === null)).toBe(false)
    expect(await row()).toMatchObject({ askedBy: 'h1' })
  })

  it("gives a named model the person's effort for it, else the project's remembered one; with no model named, the machine's own", async () => {
    const { remote, hub, start } = await rig()
    const tool = hub.mgr.table.listSessions().find((s) => s.id === 'h1')!.tool
    const child = async (opts: Partial<StartOpts>) => {
      const r = await start({ tool, ...opts })
      if (!r.ok) throw new Error(r.error)
      return remote.mgr.table.listSessions().find((s) => `m1.${s.id}` === r.sessionId)!
    }
    const listed = (id: string) => ({ id, label: id, efforts: ['low', 'medium', 'high'], defaultEffort: 'low', tiers: [] })
    let reads = 0
    hub.adapters.get(tool)!.listModels = async () => (reads++, [listed('scripted-1'), listed('scripted-2'), { ...listed('scripted'), resolved: 'scripted-1' }])
    await child({ task: 'none named' })
    await child({ model: 'scripted-1', effort: 'low', task: 'both named' })
    expect(reads).toBe(0)
    hub.mgr.preferences.store.setUiPreferences({ agentModels: { [tool]: { light: { model: 'scripted-1', effort: 'low' }, heavy: { model: 'SCRIPTED-1', effort: 'high' } } } })
    hub.store.projects.setProjectToolDefaults('p-hub', tool, { model: 'scripted-2', effort: 'medium' })
    expect(await child({ model: 'scripted-1' })).toMatchObject({ model: 'scripted-1', effort: 'high' })
    expect(await child({ model: 'scripted-2', task: 'remembered' })).toMatchObject({ model: 'scripted-2', effort: 'medium' })
    expect((await child({ task: 'nothing named' })).model).not.toBe('scripted-2')
    expect(await child({ model: 'scripted', task: 'alias' })).toMatchObject({ model: 'scripted', effort: 'high' })
  })

  it("lets the session that started it change its model there, naming that session to the hub's windows, and not as the project's choice there", async () => {
    const { remote, remoteStore, hub, start } = await rig()
    const u = await ui(hub.port)
    const r = await start({})
    if (!r.ok) throw new Error(r.error)
    const set = await hub.mgr.assistantSlot.runCentraluTool('h1', 'sessions', { action: 'model', args: { sessionId: r.sessionId, model: 'scripted-1' } })
    expect(set).toMatchObject({ text: expect.stringMatching(/^Changed: /) })
    const child = remote.mgr.table.listSessions().find((s) => `m1.${s.id}` === r.sessionId)!
    expect(child.model).toBe('scripted-1')
    await eventually(() => u.events().some((e: any) => e.type === 'settings_changed' && e.sessionId === r.sessionId && e.bySession === 'h1'))
    expect(remoteStore.projects.projectToolDefaults(child.projectId!)[child.tool]?.model).not.toBe('scripted-1')
  })

  it("keeps the caller's children's records here when the caller is archived, as a local child keeps its parent", async () => {
    const { remote, hub, start, records } = await rig()
    const r = await start({})
    if (!r.ok) throw new Error(r.error)
    expect(records()).toHaveLength(1)
    await hub.mgr.archive.trash.trashSession('h1')
    expect(records()).toMatchObject([{ sessionId: r.sessionId, callerId: 'h1' }])
    expect(remote.mgr.table.listSessions().some((s) => `m1.${s.id}` === r.sessionId)).toBe(true)
  })

  it('starts it in a new place there with no card, its task as mail, and every start the same', async () => {
    const { remote, start, card, taskOf, projectOf } = await rig()
    const r = await start()
    if (!r.ok) throw new Error(r.error)
    expect(card()).toBeFalsy()
    const child = remote.mgr.table.listSessions().find((s) => `m1.${s.id}` === r.sessionId)!
    expect(child).toMatchObject({ projectId: projectOf(r.sessionId), permissionPreset: 'ask', level: 1 })
    expect(taskOf(child.id)).toMatchObject({ kind: 'message', needsReply: true, body: 'say hello' })
    expect(await start({ task: 'once more' })).toMatchObject({ ok: true })
    expect(card()).toBeFalsy()
  })
})
