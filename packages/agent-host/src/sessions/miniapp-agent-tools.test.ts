import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SessionInfo } from '@cc/protocol'
import { PROJECT_MINIAPPS, plantMiniapp, until } from '../miniapps/runtime/test-helpers.js'
import { brokerWorld, type BrokerWorld } from './app-broker.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

let w: BrokerWorld

beforeEach(async () => {
  w = await brokerWorld({ plantMiniapp, PROJECT_MINIAPPS })
})
afterEach(async () => {
  await w.dispose()
})

const start = async (permissionPreset: 'ask' | 'auto') => (await w.rpc('agents.createSession', { projectId: w.projectId, cwd: w.repo, tool: 'claude', permissionPreset })) as SessionInfo

async function agentOf(caller: SessionInfo): Promise<SessionInfo> {
  const before = w.agentSessions().length
  const out = await w.callFromSession(caller, 'app-notes', { tool: 'run_agent', args: { task: 'sort the notes' } })
  expect(out.isError).toBeFalsy()
  return (await until(() => w.agentSessions(), (l) => l.length > before)).at(-1)!
}

describe("the session a mini app's own agent runs in", () => {
  beforeEach(async () => {
    w.plant('notes', { agent: true })
    w.plant('helper', { agent: true })
    await trustedProject(w.rpc, plantMiniapp(`${w.root}/own`, 'mine'))
    w.rt.refresh()
  })

  it("has that mini app's tools and can call them, and no other mini app's", async () => {
    const agent = await agentOf(await start('auto'))
    const apps = w.mgr.apps.sessionAppsHub()!.liveFor(agent.id)!
    expect(apps.current().map((a) => a.server)).toEqual(['app-notes'])
    expect((await apps.call('app-notes', 'model_only', {})).isError).toBeFalsy()
    expect((await apps.call('app-helper', 'model_only', {})).isError).toBe(true)
    expect(w.mgr.apps.appReach(agent.id, { projectId: w.projectId, appId: 'notes' })).toEqual({ reachable: true })
    expect(w.mgr.apps.appReach(agent.id, { projectId: w.projectId, appId: 'helper' })).toMatchObject({ reachable: false })
  })

  it('finds and attaches no other mini app', async () => {
    const agent = await agentOf(await start('auto'))
    const access = w.mgr.apps.appAccess!
    expect(access.find(agent.id)).toEqual({ ok: true, apps: [] })
    expect(await access.attach(agent.id, 'notes')).toMatchObject({ ok: true, server: 'app-notes', already: true })
    expect(await access.attach(agent.id, 'mine')).toMatchObject({ ok: false })
    expect(await access.attach(agent.id, 'helper')).toMatchObject({ ok: false })
    expect(w.mgr.apps.sessionAppsHub()!.liveFor(agent.id)!.current().map((a) => a.server)).toEqual(['app-notes'])
  })

  it('never runs above the lowest preset among the sessions with a call open into the mini app, its own calls among them', async () => {
    const agent = await agentOf(await start('ask'))
    expect(agent.permissionPreset).toBe('ask')
    expect((await agentOf(agent)).permissionPreset).toBe('ask')
  })
})

describe('a session such an agent asks for', () => {
  const servers = (id: string) => w.mgr.apps.sessionAppsHub()!.liveFor(id)!.current().map((a) => a.server)

  async function childOf(parent: SessionInfo): Promise<SessionInfo> {
    const before = new Set(w.mgr.table.listSessions().map((s) => s.id))
    const said = await w.claude.handles.get(parent.id)!.opts.centraluTools!.run('sessions', { action: 'create_sub', args: { task: 'dig', tool: 'claude' } })
    const made = w.mgr.table.listSessions().filter((s) => !before.has(s.id))
    expect(made, JSON.stringify(said)).toMatchObject([{ askedBy: parent.id }])
    return made[0]!
  }

  beforeEach(async () => {
    w.plant('notes', { agent: true })
    w.plant('helper', { agent: true })
    await trustedProject(w.rpc, plantMiniapp(`${w.root}/own`, 'mine'))
    w.rt.refresh()
    w.mgr.preferences.store.setUiPreferences({ agentDepth: 3 })
  })

  it("keeps that mini app's tools and gets no other's, and so does the one it asks for", async () => {
    const child = await childOf(await agentOf(await start('auto')))
    const access = w.mgr.apps.appAccess!
    for (const s of [child, await childOf(child)]) {
      expect(servers(s.id)).toEqual(['app-notes'])
      const apps = w.mgr.apps.sessionAppsHub()!.liveFor(s.id)!
      expect((await apps.call('app-notes', 'model_only', {})).isError).toBeFalsy()
      expect((await apps.call('app-helper', 'model_only', {})).isError).toBe(true)
      expect(access.find(s.id)).toEqual({ ok: true, apps: [] })
      expect(await access.attach(s.id, 'mine')).toMatchObject({ ok: false })
    }
  })

  it('keeps them after a restart, once the asker is deleted for good, and in the session it is handed off to', async () => {
    const agent = await agentOf(await start('auto'))
    const child = await childOf(agent)
    await w.rpc('agents.deleteSession', { sessionId: agent.id })
    await w.rpc('trash.purge', { sessionId: agent.id })
    await w.rpc('agents.restartSession', { sessionId: child.id })
    expect(servers(child.id)).toEqual(['app-notes'])
    const { heir } = (await w.rpc('agents.handoff', { sessionId: child.id, tool: 'claude', deleteOld: true })) as { heir: SessionInfo }
    expect(heir.askedBy).toBeUndefined()
    await w.rpc('trash.purge', { sessionId: child.id })
    expect(servers(heir.id)).toEqual(['app-notes'])
    expect(w.mgr.apps.appReach(heir.id, { projectId: w.projectId, appId: 'helper' })).toMatchObject({ reachable: false })
  })

  it('leaves nothing kept when it does not start', async () => {
    const agent = await agentOf(await start('auto'))
    w.claude.starting = Promise.reject(new Error('no room'))
    w.claude.starting.catch(() => undefined)
    await w.claude.handles.get(agent.id)!.opts.centraluTools!.run('sessions', { action: 'create_sub', args: { task: 'dig', tool: 'claude' } })
    expect(w.claude.opened).toHaveLength(3)
    expect(w.store.settings.settingKeys('only_miniapp:')).toEqual([])
  })

  it("has all its project's mini apps when an ordinary session asks", async () => {
    expect(servers((await childOf(await start('auto'))).id)).toEqual(['app-helper', 'app-notes'])
  })
})
