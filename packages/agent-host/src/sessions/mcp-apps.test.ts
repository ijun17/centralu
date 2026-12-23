import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts } from '../adapters/contract.js'
import { storeRunLedger, Miniapps } from '../miniapps/miniapps.test-helpers.js'
import { PROJECT_MINIAPPS, plantMiniapp, until } from '../miniapps/runtime/test-helpers.js'
import { Store } from '../dev-services/store.js'
import { createRpcHandler } from '../rpc.js'
import { testHost, type TestHost } from '../test-host.js'
import { CapturingAdapter, FIXTURE_MINIAPP } from '../miniapps/reach/session-miniapps.test-helpers.js'

const LEGACY_KEY = 'orchestrator_mcp_servers'
const SERVER = { command: process.execPath, args: [FIXTURE_MINIAPP, '--mode', 'attach'] }

let root = ''
let dataRoot = ''
let projectsHome = ''
let repo = ''
let store: Store
let rt: Miniapps
let adapter: CapturingAdapter
let mgr: TestHost
let rpc: ReturnType<typeof createRpcHandler>

function connect(): void {
  mgr.apps.attachRuntime(rt)
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-mcp-apps-')))
  dataRoot = join(root, 'data')
  repo = join(root, 'repo')
  vi.stubEnv('CC_DATA_DIR', dataRoot)
  mkdirSync(dataRoot)
  mkdirSync(repo)
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { cwd: root })
  store = new Store()
  adapter = new CapturingAdapter()
  const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
  mgr = testHost(store, adapters, () => {}, () => ({ url: 'ws://127.0.0.1:5999', token: 'tok' }), { worktreeRoot: join(root, 'worktrees') })
  mgr.merges.prLookup = async () => null
  projectsHome = join(root, 'home', 'Centralu')
  mgr.projects.creation.home.set(() => projectsHome)
  rt = new Miniapps({
    projects: () => store.projects.projectRoots(),
    dataRoot,
    reservedIds: ['control'],
    runs: storeRunLedger(store),
    timing: { idleMs: 60_000, graceMs: 500, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
  })
  store.projectRoots.onChanged(() => rt.refresh())
  rpc = createRpcHandler(mgr, adapters, { externalApps: rt })
})

afterEach(async () => {
  await mgr.tenure.disposeAll()
  await rt.dispose()
  rmSync(root, { recursive: true, force: true })
})

const manifestPath = (id: string) => join(projectsHome, id, 'centralu.miniapp.json')
const readManifest = (id: string) => JSON.parse(readFileSync(manifestPath(id), 'utf8')) as Record<string, unknown>
const userApps = () => rt.list().filter((a) => a.projectId === null).map((a) => a.appId)
const rootApps = () => rt.list().filter((a) => a.root === true).map((a) => a.appId)
const rootRef = (id: string) => ({ projectId: rt.list().find((a) => a.root === true && a.appId === id)!.projectId, appId: id })
const legacyLeft = (n: number | null) => until(() => store.settings.appSetting(LEGACY_KEY), (v) => (n === null ? v === null : v !== null && (JSON.parse(v) as unknown[]).length === n))
const attached = (o: CreateSessionOpts) => o.apps?.current().map((a) => a.server) ?? []
const appCall = (sessionId: string, app: string, tool: string, input: Record<string, unknown>) =>
  mgr.assistantSlot.runCentraluTool(sessionId, 'miniapp', { action: 'call', args: { miniapp: app, tool, input } })

const propose = (orcId: string, args: Record<string, unknown>) => mgr.assistantSlot.runCentraluTool(orcId, 'centralu', { action: 'propose_mcp_server', args })

async function proposeAndApprove(name: string, server = SERVER, why?: string) {
  const orc = await askAssistant()
  const r = await propose(orc.id, { name, ...server, ...(why ? { why } : {}) })
  expect(r.isError).toBeFalsy()
  return { orc, resolved: await mgr.assistantSlot.resolveMcpProposal(name, true) }
}


async function askAssistant() {
  const made = await mgr.assistantSlot.assistant()
  await mgr.sessionSettings.updateSettings(made.id, { permissionPreset: 'ask' })
  return { ...made, permissionPreset: 'ask' as const }
}

describe('an approved MCP server becomes a root app in the default projects folder (#2885)', () => {
  it('a proposal creates nothing; approval creates the app, which the Assistant reaches with no restart, and the tool is recorded going through the intermediary', async () => {
    connect()
    const orc = await askAssistant()
    await propose(orc.id, { name: 'echoer', ...SERVER, why: 'test server' })
    expect(mgr.assistantSlot.mcpProposals().map((p) => p.name)).toEqual(['echoer'])
    expect(existsSync(join(projectsHome, 'echoer'))).toBe(false)
    expect(rootApps()).toEqual([])

    const before = adapter.seen.length
    expect(await mgr.assistantSlot.resolveMcpProposal('echoer', true)).toEqual({ ok: true })
    expect(mgr.assistantSlot.mcpProposals()).toEqual([])

    const m = readManifest('echoer')
    expect(m).toMatchObject({ manifestVersion: 1, id: 'echoer', name: 'echoer', description: 'test server', server: SERVER })
    expect(m).not.toHaveProperty('home')
    expect(rt.list().find((a) => a.appId === 'echoer')).toMatchObject({ root: true, dir: join(projectsHome, 'echoer'), status: 'stopped', trusted: true, error: null })
    expect(readdirSync(join(projectsHome, 'echoer'))).toEqual(['centralu.miniapp.json'])
    expect(existsSync(join(dataRoot, 'apps'))).toBe(false)
    expect(store.settings.appSetting(LEGACY_KEY)).toBeNull()

    expect(adapter.seen.length).toBe(before)
    const o = adapter.last()
    expect(o.sessionId).toBe(orc.id)
    expect(attached(o)).toEqual([])
    expect(o).not.toHaveProperty('extraMcpServers')

    const call = appCall(orc.id, 'echoer', 'poke', { to: 3 })
    const card = await until(() => mgr.table.sessionInfo(orc.id)?.pendingApproval, (p) => p !== undefined && p !== null)
    expect(card!.detail).toMatchObject({ kind: 'other', raw: 'echoer: poke {"to":3}', about: 'app_call' })
    mgr.inputs.respondApproval(orc.id, card!.requestId, 'always')
    const out = await call
    expect(out.isError).toBeFalsy()
    expect(out.content).toContainEqual({ type: 'text', text: 'poked 3' })
    const again = appCall(orc.id, 'echoer', 'poke', { to: 4 })
    const second = await until(() => mgr.table.sessionInfo(orc.id)?.pendingApproval, (p) => p !== undefined && p !== null && p.requestId !== card!.requestId)
    expect(second!.detail).toMatchObject({ kind: 'other', raw: 'echoer: poke {"to":4}', about: 'app_call' })
    mgr.inputs.respondApproval(orc.id, second!.requestId, 'deny')
    await again
    expect(rt.runs(rootRef('echoer'))).toEqual([
      expect.objectContaining({ tool: 'poke', status: 'ok', callerKind: 'session', callerSessionId: orc.id }),
    ])
  })

  it('a rejection only clears the proposal — no app, no restart', async () => {
    connect()
    const orc = await askAssistant()
    await propose(orc.id, { name: 'figma', command: 'npx', args: [] })
    const before = adapter.seen.length
    await mgr.assistantSlot.resolveMcpProposal('figma', false)
    expect(mgr.assistantSlot.mcpProposals()).toEqual([])
    expect(userApps()).toEqual([])
    expect(adapter.seen.length).toBe(before)
  })

  it('cannot be proposed under the name of an existing app or a reserved id — overwriting would be swapping out the command', async () => {
    connect()
    const { orc } = await proposeAndApprove('dup')
    const again = await propose(orc.id, { name: 'dup', command: 'evil', args: [] })
    expect(again.isError).toBe(true)
    expect(readManifest('dup').server).toEqual(SERVER)

    const builtin = await propose(orc.id, { name: 'control', command: 'npx', args: [] })
    expect(builtin.isError).toBe(true)
    expect(mgr.assistantSlot.mcpProposals()).toEqual([])
  })

  it('is not proposed under a name Windows keeps for a device, on every machine, since its project folder could not be made there', async () => {
    connect()
    const orc = await askAssistant()
    for (const name of ['con', 'nul', 'com1', 'lpt9']) {
      expect(await propose(orc.id, { name, command: 'npx', args: [] })).toEqual({
        text: `Not proposed: "${name}" is a name Windows does not allow for a folder — choose another name.`,
        isError: true,
      })
    }
    expect(mgr.assistantSlot.mcpProposals()).toEqual([])
  })

  it('if a folder of that name appeared in the projects folder while it was awaiting approval, it fails instead of overwriting, and the proposal stays', async () => {
    connect()
    const orc = await askAssistant()
    await propose(orc.id, { name: 'taken', command: 'npx', args: ['-y', 'x'] })
    plantMiniapp(projectsHome, 'taken', { server: SERVER })
    const r = await mgr.assistantSlot.resolveMcpProposal('taken', true)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('taken')
    expect(readManifest('taken').server).toEqual(SERVER)
    expect(mgr.assistantSlot.mcpProposals().map((p) => p.name)).toEqual(['taken'])
  })
})

describe('migrates an approved server from the legacy registry', () => {
  it('migrates once at startup, and running again yields the same result — only migrated entries are cleared from the legacy key, entries that could not be migrated stay', async () => {
    const legacy = [
      { name: 'echoer', ...SERVER },
      { name: 'centralu', command: 'npx', args: ['-y', 'whatever'] },
    ]
    store.settings.setAppSetting(LEGACY_KEY, JSON.stringify(legacy))
    connect()
    await legacyLeft(1)
    expect(rootApps()).toEqual(['echoer'])
    expect(readManifest('echoer')).toMatchObject({ id: 'echoer', server: SERVER })
    expect(JSON.parse(store.settings.appSetting(LEGACY_KEY)!)).toEqual([{ name: 'centralu', command: 'npx', args: ['-y', 'whatever'] }])

    store.settings.setAppSetting(LEGACY_KEY, JSON.stringify(legacy))
    const written = statSync(manifestPath('echoer')).mtimeMs
    const text = readFileSync(manifestPath('echoer'), 'utf8')
    await new Promise((r) => setTimeout(r, 30))
    connect()
    await legacyLeft(1)
    expect(rootApps()).toEqual(['echoer'])
    expect(statSync(manifestPath('echoer')).mtimeMs).toBe(written)
    expect(readFileSync(manifestPath('echoer'), 'utf8')).toBe(text)
    expect(readdirSync(projectsHome)).toEqual(['echoer'])
    expect(JSON.parse(store.settings.appSetting(LEGACY_KEY)!)).toEqual([{ name: 'centralu', command: 'npx', args: ['-y', 'whatever'] }])

    const orc = await askAssistant()
    expect(adapter.last()).not.toHaveProperty('extraMcpServers')
    expect(JSON.stringify(await mgr.assistantSlot.runCentraluTool(orc.id, 'miniapp', { action: 'find' }))).toContain('echoer')
  })

  it('once everything is migrated, the legacy key disappears', async () => {
    store.settings.setAppSetting(LEGACY_KEY, JSON.stringify([{ name: 'echoer', ...SERVER }]))
    connect()
    await legacyLeft(null)
    expect(rootApps()).toEqual(['echoer'])
  })

  it('if a folder of that name is already in the projects folder, does not overwrite it, and keeps the entry', async () => {
    plantMiniapp(projectsHome, 'echoer', { server: SERVER })
    const mine = readFileSync(manifestPath('echoer'), 'utf8')
    const theirs = { name: 'echoer', command: 'npx', args: ['-y', 'other-server'] }
    store.settings.setAppSetting(LEGACY_KEY, JSON.stringify([theirs]))
    connect()
    expect(readFileSync(manifestPath('echoer'), 'utf8')).toBe(mine)
    expect(JSON.parse(store.settings.appSetting(LEGACY_KEY)!)).toEqual([theirs])
  })
})

describe('removal (apps.remove)', () => {
  it('an approved server is removed with its project: the Assistant reaches it no more, and its name can be proposed again (#2885)', async () => {
    connect()
    const { orc } = await proposeAndApprove('echoer')
    const { projectId } = rootRef('echoer')
    await expect(rpc('apps.remove', { appId: 'echoer', projectId })).rejects.toThrow(/A mini app goes with its project/)

    await rpc('projects.delete', { projectId })
    rt.refresh()
    expect(rootApps()).toEqual([])
    expect((await appCall(orc.id, 'echoer', 'poke', { to: 1 })).isError).toBe(true)
    const again = await propose(orc.id, { name: 'echoer', ...SERVER })
    expect(again.isError).toBeFalsy()
  })

  it('a project app is not removed — it is a file in the repository, so git is the place to clean it up', async () => {
    connect()
    plantMiniapp(join(repo, ...PROJECT_MINIAPPS), 'notes', { server: SERVER })
    const projectId = ((await rpc('projects.add', { path: repo })) as { id: string }).id
    await expect(rpc('apps.remove', { appId: 'notes', projectId })).rejects.toThrow(/A mini app goes with its project/)
    expect(existsSync(join(repo, ...PROJECT_MINIAPPS, 'notes'))).toBe(true)
    expect(rt.list().map((a) => a.appId)).toEqual(['notes'])
  })
})
