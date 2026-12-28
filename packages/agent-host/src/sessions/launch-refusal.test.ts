import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ASSISTANT_KIND, type AdapterCapabilities, type SessionInfo } from '@cc/protocol'
import { managerWorld } from './manager.test-helpers.js'
import { plantOldCoordinator } from './old-coordinator.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

let dir: string
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'cc-refusal-')))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function limitedWorld() {
  const world = managerWorld()
  const limits: Partial<AdapterCapabilities> = { keepsRepoFilesOut: false }
  Object.assign(world.codexAdapter, { capabilities: { ...world.codexAdapter.capabilities, ...limits } })
  world.codexAdapter.descriptor = { ...world.codexAdapter.descriptor, name: 'codex', label: 'Limited' }
  return world
}

describe('launching a tool that declares limits', () => {
  it('refuses an untrusted project before any process starts', async () => {
    const world = limitedWorld()
    const p = (await world.rpc('projects.add', { path: dir })) as { id: string }
    await expect(world.rpc('agents.createSession', { projectId: p.id, cwd: dir, tool: 'codex' })).rejects.toThrow('starting sessions is refused')
    expect(world.codexAdapter.lastOpts).toBeNull()
  })

  it('starts it in a trusted project', async () => {
    const world = limitedWorld()
    const p = (await trustedProject(world.rpc, dir)) as { id: string }
    await world.rpc('agents.createSession', { projectId: p.id, cwd: dir, tool: 'codex' })
    expect(world.codexAdapter.lastOpts?.projectTrusted).toBe(true)
  })

  it('lets the Assistant, which reads no files, run on it (#2712)', async () => {
    const world = limitedWorld()
    await world.rpc('assistant.configure', { tool: 'codex' })
    expect(world.store.settings.appSetting('assistant_tool')).toBe('codex')
  })

  it('still refuses it to every other session without a trusted project, by the rule a tool switch reads', async () => {
    const world = limitedWorld()
    const p = (await trustedProject(world.rpc, dir)) as { id: string }
    const created = (await world.rpc('agents.createSession', { projectId: p.id, cwd: dir, tool: 'codex' })) as { id: string }
    const s = world.mgr.table.listSessions().find((x) => x.id === created.id)!
    const refusal = (m: SessionInfo) => world.mgr.processes.toolRefusal(m, 'codex')
    expect(refusal(s)).toBeNull()
    expect(refusal({ ...s, projectId: null })).toContain('Limited cannot be kept from reading')
    expect(refusal({ ...s, projectId: null, kind: ASSISTANT_KIND })).toBeNull()
  })

  it('refuses it to a coordinator an older build left, as to any other session with no project', () => {
    const world = limitedWorld()
    const id = plantOldCoordinator(world.store, { name: 'Old', memberSessionIds: [], roleAppend: '', tool: 'codex' })
    const row = world.store.sessions.listSessions().find((s) => s.id === id)!
    expect(world.mgr.processes.toolRefusal(row, 'codex')).toContain('runs only in trusted projects')
  })

  it('leaves a tool without limits as it was', async () => {
    const world = managerWorld()
    const p = (await trustedProject(world.rpc, dir)) as { id: string }
    await world.rpc('agents.createSession', { projectId: p.id, cwd: dir, tool: 'codex' })
    expect(world.codexAdapter.lastOpts).toBeTruthy()
  })
})

describe("the default tool of an app's agent with no project", () => {
  it("follows the Assistant's tool", async () => {
    const world = managerWorld()
    expect(world.mgr.toolRegistry.defaultToolFor(null)).toBe('claude')
    await world.rpc('assistant.configure', { tool: 'codex' })
    expect(world.mgr.toolRegistry.defaultToolFor(null)).toBe('codex')
  })
})
