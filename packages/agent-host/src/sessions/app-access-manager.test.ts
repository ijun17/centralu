import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, SessionHandle } from '../adapters/contract.js'
import { UsedIn } from '../miniapps/used-in/used-in.test-helpers.js'
import { Miniapps } from '../miniapps/miniapps.test-helpers.js'
import { PROJECT_MINIAPPS, plantMiniapp } from '../miniapps/runtime/test-helpers.js'
import { Store } from '../dev-services/store.js'
import { wireHostMail } from './host-mail.test-helpers.js'
import { createRpcHandler } from '../rpc.js'
import { testHost, type TestHost } from '../test-host.js'
import { CapturingAdapter as BaseAdapter, FIXTURE_MINIAPP } from '../miniapps/reach/session-miniapps.test-helpers.js'
import { fixtureGit, removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'

class Handle implements SessionHandle {
  externalId = 'ext-1'
  constructor(readonly sessionId: string) {}
  send() {}
  respondApproval() {
    return false
  }
  interrupt() {}
  async dispose() {}
}

class CapturingAdapter extends BaseAdapter {
  override descriptor = { name: 'x', label: 'X', mark: 'X', install: 'x', login: 'x' }
  startServers = new Map<string, string[] | undefined>()
  failNext = false
  failedId = ''
  protected override handle(opts: CreateSessionOpts) {
    this.startServers.set(opts.sessionId, servers(opts))
    if (this.failNext) {
      this.failNext = false
      this.failedId = opts.sessionId
      throw new Error('the tool did not start')
    }
    return new Handle(opts.sessionId)
  }
}

let root = ''
let store: Store
let rt: Miniapps
let claude: CapturingAdapter
let codex: CapturingAdapter
let mgr: TestHost
let rpc: ReturnType<typeof createRpcHandler>
let alpha = ''
let beta = ''

function repo(name: string): string {
  const dir = join(root, name)
  fixtureGit(root, ['init', '-q', '-b', 'main', dir])
  writeFileSync(join(dir, 'a.txt'), 'hello\n')
  fixtureGit(dir, ['add', '.'])
  fixtureGit(dir, ['commit', '-qm', 'init'])
  return dir
}

const appServer = { server: { command: process.execPath, args: [FIXTURE_MINIAPP, '--mode', 'attach'] } }
const plantRoot = (project: string, id: string) => plantMiniapp(root, project, { ...appServer, id, name: `App ${id}`, description: `test mini app ${id}` })

const servers = (o: CreateSessionOpts) => o.apps?.current().map((a) => a.server)
const tool = (sessionId: string, name: string, args: Record<string, unknown> = {}) => mgr.assistantSlot.runCentraluTool(sessionId, name, args)
const call = (sessionId: string, app: string, name: string, input: Record<string, unknown> = {}) => tool(sessionId, 'miniapp', { action: 'call', args: { miniapp: app, tool: name, input } })
const find = (sessionId: string) => tool(sessionId, 'miniapp', { action: 'find' })
const attach = (sessionId: string, app: string) => tool(sessionId, 'miniapp', { action: 'find', args: { miniapp: app } })
const refusedBy = (why: string, verb = 'found') => `Not ${verb}: ${why}`

beforeEach(async () => {
  root = tempRoot('cc-app-access-')
  const dataRoot = join(root, 'data')
  vi.stubEnv('CC_DATA_DIR', dataRoot)
  mkdirSync(dataRoot)
  const a = repo('alpha')
  const b = repo('beta')
  plantRoot('beta', 'board')
  plantMiniapp(join(b, ...PROJECT_MINIAPPS), 'secret', appServer)

  store = new Store()
  claude = new CapturingAdapter('claude')
  codex = new CapturingAdapter('codex')
  const adapters = new Map<ToolName, AgentAdapter>([
    ['claude', claude],
    ['codex', codex],
  ])
  mgr = testHost(store, adapters, () => {}, () => ({ url: 'ws://127.0.0.1:5999', token: 'tok' }), { worktreeRoot: join(root, 'worktrees') })
  mgr.merges.prLookup = async () => null
  wireHostMail(mgr, store)
  const usedIn = new UsedIn(store.settings)
  rt = new Miniapps({ projects: () => store.projects.projectRoots(), dataRoot, reservedIds: ['control'], usedIn })
  mgr.apps.attachRuntime(rt, { toolListWaitMs: 10_000 })
  store.projectRoots.onChanged(() => rt.refresh())
  rpc = createRpcHandler(mgr, adapters, { externalApps: rt, usedIn })
  alpha = ((await rpc('projects.add', { path: a })) as { id: string }).id
  beta = ((await rpc('projects.add', { path: b })) as { id: string }).id
  await rpc('projects.setTrusted', { projectId: alpha, trusted: true })
  await rpc('projects.setTrusted', { projectId: beta, trusted: true })
})

const card = (sessionId: string) => mgr.table.listSessions().find((x) => x.id === sessionId)?.pendingApproval ?? undefined

afterEach(async () => {
  await mgr.tenure.disposeAll()
  await rt.dispose()
  await removeTree(root)
})

const create = async (projectId: string, t: ToolName) =>
  (await rpc('agents.createSession', { projectId, cwd: join(root, projectId === alpha ? 'alpha' : 'beta'), tool: t })) as SessionInfo

describe('trust', () => {
  it.each(['claude', 'codex'] as const)('%s: auto does not attach or call an untrusted project\'s app, from any caller', async (cli) => {
    const s = await mgr.starts.createSession({ projectId: alpha, cwd: join(root, 'alpha'), tool: cli, permissionPreset: 'auto' })
    await rpc('projects.setTrusted', { projectId: alpha, trusted: false })
    await rpc('projects.setTrusted', { projectId: beta, trusted: false })
    rt.refresh()
    expect(rt.list().find((a) => a.appId === 'board')?.status).toBe('untrusted')
    expect((await find(s.id)).text).not.toContain('beta/board')
    expect(await attach(s.id, 'beta/board')).toEqual({ isError: true, text: expect.stringMatching(/^Not found: Project "alpha" is not trusted, so attaching mini apps is refused/) })
    expect(card(s.id)).toBeUndefined()
    expect((await rt.call({ projectId: beta, appId: 'board' }, 'peek', {}, { kind: 'session', sessionId: s.id })).status).toBe('rejected')
  })

  it.each(['ask'] as const)('%s still refuses untrusted callers and target apps', async (preset) => {
    const s = await mgr.starts.createSession({ projectId: alpha, cwd: join(root, 'alpha'), tool: 'claude', permissionPreset: preset })
    await rpc('projects.setTrusted', { projectId: beta, trusted: false })
    rt.refresh()
    expect(await attach(s.id, 'beta/board')).toEqual({ isError: true, text: refusedBy('beta/board is in a project the person has not trusted, so it does not run.') })
    await rpc('projects.setTrusted', { projectId: alpha, trusted: false })
    const listed = (await find(s.id)).text
    expect(listed).toContain('No Centralu mini app matches.')
    expect(listed).toContain('not trusted')
    expect(card(s.id)).toBeUndefined()
  })
})

describe('an app off on this computer (apps.setOff, #1938)', () => {
  it("is taken from its own project's sessions and from one that attached it, refused by name, and given back when on", async () => {
    const own = await create(beta, 'claude')
    const ownOpts = claude.last()
    const other = await create(alpha, 'codex')
    await attach(other.id, 'beta/board')
    const otherOpts = codex.last()
    expect([servers(ownOpts), servers(otherOpts)]).toEqual([['app-board', 'app-secret'], ['app-board']])
    expect((await call(own.id, 'board', 'peek')).isError).toBe(false)

    await rpc('apps.setOff', { appId: 'board', projectId: beta, off: true })
    expect(store.settings.appSetting(`miniapp_off:${beta}/board`)).toBe('1')
    await eventually(() => servers(ownOpts)!.length === 1 && servers(otherOpts)!.length === 0)
    expect(rt.list().find((a) => a.appId === 'board')).toMatchObject({ status: 'stopped', off: true })
    expect((await call(own.id, 'board', 'peek')).isError).toBe(true)
    expect(await rpc('apps.reach', { sessionId: own.id, appId: 'board', projectId: beta })).toEqual({ reachable: false, reason: 'app-unusable', status: 'off' })
    expect((await find(other.id)).text).not.toContain('beta/board')
    expect(await attach(other.id, 'beta/board')).toEqual({ isError: true, text: refusedBy("beta/board is turned off on this computer, so nothing ran. Only the person can turn it on (its project's Settings → Mini apps).") })
    expect(await attach(own.id, 'beta/board')).toEqual({ isError: true, text: refusedBy("beta/board is turned off on this computer, so nothing ran. Only the person can turn it on (its project's Settings → Mini apps).") })
    expect(rt.list().find((a) => a.appId === 'board')?.status).toBe('stopped')

    await rpc('apps.setOff', { appId: 'board', projectId: beta, off: false })
    expect(store.settings.appSetting(`miniapp_off:${beta}/board`)).toBeNull()
    await eventually(() => servers(ownOpts)!.length === 2 && servers(otherOpts)!.length === 1)
    expect((await call(own.id, 'board', 'peek')).isError).toBe(false)
    await expect(rpc('apps.setOff', { appId: 'nope', projectId: beta, off: true })).rejects.toThrow(/no such mini app/)
  })
})

describe('a mini app whose "Used in" list is empty (#3018)', () => {
  it('keeps its process and answers tool calls from its own project and from another, until it is turned off', async () => {
    const own = await create(beta, 'claude')
    const other = await create(alpha, 'codex')
    expect((await call(own.id, 'board', 'peek')).isError).toBe(false)
    await rpc('miniapps.setUsedIn', { miniappId: 'board', projectId: beta, projects: [] })
    const board = () => rt.list().find((a) => a.appId === 'board')
    expect(board()).toMatchObject({ status: 'running', usedIn: [] })
    expect(board()?.off).toBeUndefined()
    expect((await call(own.id, 'board', 'peek')).isError).toBe(false)
    await attach(other.id, 'beta/board')
    expect((await call(other.id, 'board', 'peek')).isError).toBe(false)
    await rpc('apps.setOff', { appId: 'board', projectId: beta, off: true })
    await eventually(() => board()?.status === 'stopped')
    expect((await call(own.id, 'board', 'peek')).isError).toBe(true)
  })
})

describe('reaching an app from a session (app find, app call)', () => {
  it.each(['claude', 'codex'] as const)("%s: another project's root app is the session's at once through the app tool, with no card and nothing restarted", async (cli) => {
    const adapter = cli === 'claude' ? claude : codex
    const s = await create(alpha, cli)
    const o = adapter.last()
    expect((await find(s.id)).text).toContain('- board (project beta): ')

    const attached = await attach(s.id, 'beta/board')
    expect(attached.isError).toBeFalsy()
    expect(attached.text).toMatch(/^board, \d+ tools\./)
    expect(attached.text).toContain('poke')
    expect(card(s.id)).toBeUndefined()
    expect(servers(o)).toEqual(['app-board'])
    expect((await find(s.id)).text).toContain('- board (yours): ')
    expect((await call(s.id, 'board', 'peek')).isError).toBe(false)
    expect(adapter.seen).toHaveLength(1)
  })

  it("another project's inner app is refused with no card; the session's own project's apps are its own", async () => {
    const s = await create(alpha, 'claude')
    const inside = { isError: true, text: expect.stringContaining(refusedBy('beta/secret is a mini app inside its project, which only that project\'s sessions use', 'called')) }
    expect((await find(s.id)).text).not.toContain('secret')
    expect(await call(s.id, 'beta/secret', 'peek')).toEqual(inside)
    expect(card(s.id)).toBeUndefined()
    expect(servers(claude.last())).toEqual([])
    const own = await create(beta, 'claude')
    expect(servers(claude.last())).toEqual(['app-board', 'app-secret'])
    expect((await call(own.id, 'secret', 'peek')).isError).toBe(false)
  })

  it('a call by name reaches an app the session has not found yet', async () => {
    const s = await create(alpha, 'claude')
    expect(servers(claude.last())).toEqual([])
    expect((await call(s.id, 'beta/board', 'peek')).isError).toBe(false)
    expect(servers(claude.last())).toEqual(['app-board'])
  })

  it('a session in a project that is not trusted cannot reach an app', async () => {
    const s = await create(alpha, 'claude')
    await attach(s.id, 'beta/board')
    expect((await call(s.id, 'board', 'peek')).isError).toBe(false)

    await rpc('projects.setTrusted', { projectId: alpha, trusted: false })
    expect((await find(s.id)).text).toContain('not trusted')
    expect(await attach(s.id, 'beta/board')).toEqual({ isError: true, text: expect.stringMatching(/^Not found: Project "alpha" is not trusted, so attaching mini apps is refused/) })
  })

  it('an "off" an older window sends for the session tools leaves attached apps', async () => {
    const s = await create(alpha, 'claude')
    expect((await attach(s.id, 'beta/board')).text).toMatch(/^board, \d+ tools/)
    const opts = claude.last()
    expect(servers(opts)).toEqual(['app-board'])

    await rpc('prefs.set', { patch: { sessionTools: false } })
    expect(servers(opts)).toEqual(['app-board'])
    expect((await call(s.id, 'board', 'peek')).isError).toBeFalsy()
  })

  it('an attachment survives the session being restarted (resume)', async () => {
    const s = await create(alpha, 'claude')
    await attach(s.id, 'beta/board')
    await mgr.processes.restartSession(s.id)
    expect(claude.seen).toHaveLength(2)
    expect(servers(claude.last())).toEqual(['app-board'])
  })
})

describe('a handoff carries the attached apps (#1638)', () => {
  async function handOff(from: SessionInfo, t: ToolName, removesOriginal = false) {
    mgr.handoffs.writeNote(alpha, from.id, 'NOTE BODY')
    return mgr.starts.createSession({
      projectId: alpha, cwd: join(root, 'alpha'), tool: t, permissionPreset: 'ask', initialPrompt: 'You are taking over.',
      handoff: { from: 'Planner', note: 'NOTE BODY', fromSessionId: from.id, ...(removesOriginal ? { removesOriginal: true } : {}) },
    })
  }

  async function withTwoApps(t: ToolName) {
    const g = repo('gamma')
    plantRoot('gamma', 'ledger')
    const gamma = ((await rpc('projects.add', { path: g })) as { id: string }).id
    await rpc('projects.setTrusted', { projectId: gamma, trusted: true })
    rt.refresh()
    const s = await create(alpha, t)
    expect((await attach(s.id, 'beta/board')).isError).toBeFalsy()
    expect((await attach(s.id, 'gamma/ledger')).isError).toBeFalsy()
    return s
  }

  it.each(['claude', 'codex'] as const)('%s: the successor starts with both apps, their tools callable, the original keeps its own, and the note lists them', async (cli) => {
    const adapter = cli === 'claude' ? claude : codex
    const s = await withTwoApps(cli)
    const original = adapter.last()
    const heir = await handOff(s, cli)

    const opened = adapter.last()
    expect(opened.sessionId).toBe(heir.id)
    expect(adapter.startServers.get(heir.id)).toEqual(['app-board', 'app-ledger'])
    expect(servers(opened)).toEqual(['app-board', 'app-ledger'])
    expect((await call(heir.id, 'ledger', 'peek')).isError).toBe(false)
    expect(servers(original)).toEqual(['app-board', 'app-ledger'])
    const note = store.messages.loadMessages(heir.id, 20).map((m) => m.payload as { type?: string; note?: string }).find((p) => p.type === 'handoff')?.note ?? ''
    expect(note).toContain('The previous session had these Centralu mini apps attached.')
    expect(note).toContain('- mini app "beta/board" — attached to you too — handle: app-board. Its tools are yours: miniapp(action="find", args={miniapp: "beta/board"}) lists them.')
    expect(note).toContain('- mini app "gamma/ledger" — attached to you too — handle: app-ledger.')
    expect(note).not.toContain('not attached to you')
  })

  it('when the original is removed, the successor holds the apps under its own trust', async () => {
    const s = await withTwoApps('claude')
    const heir = await handOff(s, 'claude', true)
    await mgr.archive.trash.trashSession(s.id)
    expect(claude.startServers.get(heir.id)).toEqual(['app-board', 'app-ledger'])
    expect(mgr.table.listSessions().some((x) => x.id === heir.id)).toBe(true)
  })

  it('a start that fails after the copy leaves no row of the successor', async () => {
    const s = await withTwoApps('claude')
    claude.failNext = true
    await expect(handOff(s, 'claude')).rejects.toThrow('the tool did not start')
    expect(claude.failedId).not.toBe('')
    expect(claude.startServers.get(claude.failedId)).toEqual(['app-board', 'app-ledger'])
    expect(store.settings.appSetting(`session_miniapps:${claude.failedId}`)).toBeNull()
    expect(store.settings.appSetting(`session_miniapps:${s.id}`)).not.toBeNull()
  })
})
