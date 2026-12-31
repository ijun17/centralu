import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MiniappInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter } from './adapters/contract.js'
import { Miniapps } from './miniapps/miniapps.test-helpers.js'
import { PROJECT_MINIAPPS, plantMiniapp } from './miniapps/runtime/test-helpers.js'
import { Store } from './dev-services/store.js'
import { testHost } from './test-host.js'
import { createRpcHandler } from './rpc.js'

let fixture = ''
let projRoot = ''
let store: Store
let rt: Miniapps
let rpc: ReturnType<typeof createRpcHandler>

const list = async () => (await rpc('miniapps.list', {})) as MiniappInfo[]

beforeEach(() => {
  fixture = realpathSync(mkdtempSync(join(tmpdir(), 'cc-apps-rpc-')))
  projRoot = join(fixture, 'proj')
  mkdirSync(join(fixture, 'data'))
  mkdirSync(projRoot)
  plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'notes')
  plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'live', {
    server: { command: process.execPath, args: [fileURLToPath(new URL('./miniapps/runtime/test-fixtures/app.mjs', import.meta.url)), '--mode', 'mediation'] },
  })

  store = new Store()
  const adapters = new Map<ToolName, AgentAdapter>()
  const mgr = testHost(store, adapters, () => {})
  rt = new Miniapps({ projects: () => store.projects.projectRoots(), dataRoot: join(fixture, 'data'), reservedIds: ['control'] })
  rt.refresh()
  store.projectRoots.onChanged(() => rt.refresh())
  rpc = createRpcHandler(mgr, adapters, { externalApps: rt })
})

afterEach(async () => {
  await rt.dispose()
  rmSync(fixture, { recursive: true, force: true })
})

describe('external app RPC — trust', () => {
  it('an app from a newly registered project stands in the list untrusted, and follows trust being turned on and off', async () => {
    expect(await list()).toEqual([])
    const { id, trusted } = (await rpc('projects.add', { path: projRoot })) as { id: string; trusted: boolean }
    expect(trusted).toBe(false)

    expect((await list()).filter((a) => a.appId === 'notes').map((a) => [a.appId, a.projectId, a.status])).toEqual([['notes', id, 'untrusted']])

    await rpc('projects.setTrusted', { projectId: id, trusted: true })
    expect(store.projects.projectRoots()[0]?.trusted).toBe(true)
    expect(((await rpc('projects.list', {})) as { id: string; trusted: boolean }[]).map((p) => [p.id, p.trusted])).toEqual([[id, true]])
    expect((await list()).find((a) => a.appId === 'notes')?.status).toBe('stopped')

    await rpc('projects.setTrusted', { projectId: id, trusted: false })
    expect((await list()).find((a) => a.appId === 'notes')?.status).toBe('untrusted')

    await rpc('projects.delete', { projectId: id })
    expect(await list()).toEqual([])
  })

  it('miniapps.restart only reaches discovered apps — a nonexistent app is rejected with its name', async () => {
    const { id } = (await rpc('projects.add', { path: projRoot })) as { id: string }
    await expect(rpc('miniapps.restart', { appId: 'notes', projectId: id })).resolves.toEqual({ ok: true })
    await expect(rpc('miniapps.restart', { appId: 'ghost', projectId: id })).rejects.toThrow(/There is no such mini app: .*\/ghost/)
  })

  it('setting trust on a nonexistent project does not silently succeed', async () => {
    await expect(rpc('projects.setTrusted', { projectId: 'nope', trusted: true })).rejects.toThrow(/Project not found/)
  })
})

describe('external app RPC — miniapps.invoke', () => {
  it("given a projectId, it routes through external app mediation — the caller is the view, and the app's answer is carried through as is, once", async () => {
    const { id } = (await rpc('projects.add', { path: projRoot })) as { id: string }
    await rpc('projects.setTrusted', { projectId: id, trusted: true })

    const ok = (await rpc('miniapps.invoke', { appId: 'live', projectId: id, name: 'app_only', args: {} })) as Record<string, unknown>
    expect(ok).toMatchObject({ text: '', isError: false, status: 'ok', result: { content: [{ type: 'text', text: 'app_only ran' }] } })
    expect(ok.runId).toMatch(/^run_/)

    const refused = (await rpc('miniapps.invoke', { appId: 'live', projectId: id, name: 'model_only', args: {} })) as Record<string, unknown>
    expect(refused).toMatchObject({ status: 'rejected', isError: true })
    expect(refused.text).toContain('visibility')
    expect(refused.result).toBeUndefined()
  })

  it("with no projectId the call goes to the user folder — the retired control app's tools are gone (#372)", async () => {
    await expect(rpc('miniapps.invoke', { appId: 'control', name: 'control_notify', args: { text: 'x' } })).rejects.toThrow(
      /There is no such mini app: user\/control/,
    )
  })
})
