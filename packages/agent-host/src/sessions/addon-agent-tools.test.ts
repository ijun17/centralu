import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SessionInfo } from '@cc/protocol'
import { PROJECT_APPS, plantApp, until } from '../apps/external/test-helpers.js'
import { brokerWorld, type BrokerWorld } from './app-broker.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import { join } from 'node:path'

let w: BrokerWorld

beforeEach(async () => {
  w = await brokerWorld({ plantApp, PROJECT_APPS })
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

describe("the session an add-on's own agent runs in", () => {
  beforeEach(async () => {
    w.plant('notes', { agent: true })
    w.plant('helper', { agent: true })
    await trustedProject(w.rpc, plantApp(join(w.root, 'own'), 'mine'))
    w.rt.refresh()
  })

  it("has that add-on's tools and can call them, and no other add-on's", async () => {
    const agent = await agentOf(await start('auto'))
    const apps = w.mgr.apps.sessionAppsHub()!.liveFor(agent.id)!
    expect(apps.current().map((a) => a.server)).toEqual(['app-notes'])
    expect((await apps.call('app-notes', 'model_only', {})).isError).toBeFalsy()
    expect((await apps.call('app-helper', 'model_only', {})).isError).toBe(true)
    expect(w.mgr.apps.appReach(agent.id, { projectId: w.projectId, appId: 'notes' })).toEqual({ reachable: true })
    expect(w.mgr.apps.appReach(agent.id, { projectId: w.projectId, appId: 'helper' })).toMatchObject({ reachable: false })
  })

  it('finds and attaches no other add-on', async () => {
    const agent = await agentOf(await start('auto'))
    const access = w.mgr.apps.appAccess!
    expect(access.find(agent.id)).toEqual({ ok: true, apps: [] })
    expect(await access.attach(agent.id, 'notes')).toMatchObject({ ok: true, server: 'app-notes', already: true })
    expect(await access.attach(agent.id, 'mine')).toMatchObject({ ok: false })
    expect(await access.attach(agent.id, 'helper')).toMatchObject({ ok: false })
    expect(w.mgr.apps.sessionAppsHub()!.liveFor(agent.id)!.current().map((a) => a.server)).toEqual(['app-notes'])
  })

  it('never runs above the lowest preset among the sessions with a call open into the add-on, its own calls among them', async () => {
    const agent = await agentOf(await start('ask'))
    expect(agent.permissionPreset).toBe('ask')
    expect((await agentOf(agent)).permissionPreset).toBe('ask')
  })
})
