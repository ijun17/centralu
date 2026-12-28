import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../dev-services/store.js'
import { scriptedAdapters } from '../links/scripted-agent.test-helpers.js'
import { createRpcHandler } from '../rpc.js'
import { testHost, type TestHost } from '../test-host.js'
import { trustedProject } from './trusted-project.test-helpers.js'

let root: string
let store: Store
let mgr: TestHost
let rpc: (method: string, params: unknown) => Promise<unknown>

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-linked-start-')))
  store = new Store()
  const adapters = scriptedAdapters()
  mgr = testHost(store, adapters, () => {})
  const handler = createRpcHandler(mgr, adapters)
  rpc = (method, params) => handler(method, params)
})
afterEach(async () => {
  await mgr.tenure.disposeAll()
  store.close()
  rmSync(root, { recursive: true, force: true })
})

function repo(name: string, origin: string | null): string {
  const dir = join(root, name)
  execFileSync('git', ['init', '-q', dir], { stdio: 'ignore' })
  if (origin) execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', origin], { stdio: 'ignore' })
  return dir
}

describe("a project's origin remote (#1038)", () => {
  it('is what git has for origin, and null with no origin or no repository', async () => {
    const withOrigin = (await rpc('projects.add', { path: repo('app', 'git@github.com:me/app.git') })) as { id: string }
    const noOrigin = (await rpc('projects.add', { path: repo('bare', null) })) as { id: string }
    const plain = join(root, 'plain')
    execFileSync('git', ['init', '-q', plain], { stdio: 'ignore' })
    rmSync(join(plain, '.git'), { recursive: true, force: true })
    const notRepo = (await rpc('projects.add', { path: plain })) as { id: string }
    expect(await rpc('projects.origin', { projectId: withOrigin.id })).toEqual({ origin: 'git@github.com:me/app.git' })
    expect(await rpc('projects.origin', { projectId: noOrigin.id })).toEqual({ origin: null })
    expect(await rpc('projects.origin', { projectId: notRepo.id })).toEqual({ origin: null })
  })
})

describe('a session another machine starts (#1038)', () => {
  it('is level 1 here, as one the person starts, whatever depth an older hub sends', async () => {
    const project = (await trustedProject(rpc, repo('app', null))) as { id: string; path: string }
    const child = (await rpc('agents.createSession', { projectId: project.id, cwd: project.path, tool: 'claude', agentDepth: 1 })) as { id: string; level?: number | null }
    expect(child.level).toBe(1)
    expect(store.settings.appSetting(`agent_depth:${child.id}`)).toBeNull()
  })
})

describe('a session a linked computer starts (#1273)', () => {
  const create = async (more: Record<string, unknown>, trusted = true) => {
    const project = (await trustedProject(rpc, repo(`app-${Math.random().toString(36).slice(2)}`, null))) as { id: string; path: string }
    if (!trusted) await rpc('projects.setTrusted', { projectId: project.id, trusted: false })
    return (await rpc('agents.createSession', { projectId: project.id, cwd: project.path, tool: 'claude', agentDepth: 1, ...more })) as { id: string; startedFromHub?: boolean }
  }
  const fromHub = { callerPreset: 'auto' }

  it('is marked as started from there, also after a host restart, and one the window starts is not', async () => {
    const child = await create({ fromHub })
    expect(child.startedFromHub).toBe(true)
    expect((await create({})).startedFromHub).toBeUndefined()
    await mgr.tenure.disposeAll()
    mgr = testHost(store, scriptedAdapters(), () => {})
    expect(mgr.table.listSessions().find((s) => s.id === child.id)).toMatchObject({ startedFromHub: true })
  })

  it('starts nothing in an untrusted project', async () => {
    await expect(create({ fromHub }, false)).rejects.toThrow('starting sessions is refused')
    expect(mgr.table.listSessions()).toEqual([])
  })
})

describe('what an older window or hub sends about asking (#3382)', () => {
  it('is dropped, and each answer says auto, which is how every session works', async () => {
    const project = (await trustedProject(rpc, repo('app', null))) as { id: string; path: string }
    const auto = { permissionPreset: 'auto' }
    const made = (await rpc('agents.createSession', { projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'ask', fromHub: { callerPreset: 'ask' } })) as { id: string }
    expect(made).toMatchObject(auto)
    expect(await rpc('agents.updateSettings', { sessionId: made.id, permissionPreset: 'ask' })).toMatchObject({ ...auto, applied: 'saved' })
    expect(await rpc('sessions.list', {})).toEqual([expect.objectContaining(auto)])
  })
})
