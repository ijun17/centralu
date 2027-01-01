import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { NormalizedEvent, SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../../adapters/contract.js'
import { FIXTURE_MINIAPP, CapturingAdapter } from '../reach/session-miniapps.test-helpers.js'
import { PROJECT_MINIAPPS, plantMiniapp } from '../runtime/test-helpers.js'
import { miniappTemplateDir } from '../miniapps.test-helpers.js'
import { scaffoldMiniapp } from '../runtime/miniapp-template.test-helpers.js'
import { Store } from '../../dev-services/store.js'
import { boundGit } from '../../dev-services/git-exec.js'
import { wireHostMail } from '../../sessions/host-mail.test-helpers.js'
import { trustedProject } from '../../sessions/trusted-project.test-helpers.js'
import { testHost, type TestHost } from '../../test-host.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { realOs } from '../../os/real.js'
import { SLOW, eventually } from '../../../../../tooling/test-timing.js'

const { env, files, paths } = realOs()
const join = paths.path.join

let root: string
let store: Store
let mgr: TestHost
let miniapps: ReturnType<TestHost['appsModule']['runtime']>
let hear: (e: NormalizedEvent) => void

type Row = Record<string, unknown> & { id: string }

async function project(name: string): Promise<{ id: string; path: string }> {
  const path = join(root, name)
  files.mkdirSync(path)
  await boundGit(path).run(['init', '-q', '-b', 'main'])
  return trustedProject(mgr, path)
}

function miniapp(p: { id: string; path: string }, id: string, era: 'modern' | 'legacy' = 'modern', at: 'inside' | 'root' = 'inside') {
  const log = join(root, `${id}.log`)
  const [parent, folder] = at === 'root' ? [root, paths.path.basename(p.path)] : [join(p.path, ...PROJECT_MINIAPPS), id]
  plantMiniapp(parent, folder, { id, server: { command: env.execPath, args: [FIXTURE_MINIAPP, '--mode', 'resources', '--log', log, '--broker-era', era] } })
  miniapps.externalApps.refresh()
  const call = async (tool: string, args: Record<string, unknown> = {}) => {
    const out = await miniapps.externalApps.call({ projectId: p.id, appId: id }, tool, args, { kind: 'view' })
    return { ok: out.result !== null && !out.result.isError, data: out.result?.structuredContent as Record<string, unknown>, said: JSON.stringify(out.result?.content ?? out.error) }
  }
  const updates = (): string[] => files.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { t: string; uri: string }).filter((l) => l.t === 'updated').map((l) => l.uri)
  return { id, call, updates }
}

const session = async (p: { id: string; path: string }, askedBy?: string) =>
  mgr.starts.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', ...(askedBy ? { askedBy } : {}) })
const rows = async (a: ReturnType<typeof miniapp>) => (await a.call('read', { uri: 'centralu://sessions' })).data.sessions as Row[]
const say = (s: SessionInfo, text: string) => mgr.events.onEvent({ type: 'message_delta', sessionId: s.id, role: 'assistant', text })

beforeEach(() => {
  root = tempRoot('cc-resources-')
  const dataRoot = join(root, 'data')
  files.mkdirSync(dataRoot)
  store = new Store()
  hear = () => {}
  const push = (e: NormalizedEvent) => hear(e)
  const adapters = new Map<ToolName, AgentAdapter>([['claude', new CapturingAdapter()]])
  mgr = testHost(store, adapters, push, undefined, { worktreeRoot: join(root, 'worktrees') })
  wireHostMail(mgr, store)
  miniapps = mgr.appsModule.runtime({
    store,
    dataRoot,
    push,
    sessions: mgr.apps,
    projects: mgr.projects.registry,
    data: mgr.appsModule.sessions,
    views: { allowedOrigins: [], hostPort: () => null, call: async () => ({}) },
  })
  hear = (e) => miniapps.resources.heard(e)
})
afterEach(async () => {
  await mgr.tenure.disposeAll()
  await miniapps.externalApps.dispose()
  await miniapps.views.dispose()
  store.close()
  await removeTree(root)
})

describe('what a mini app reads', () => {
  it("lists its project's sessions with what the host works out, and no other project's", { timeout: 30_000 * SLOW }, async () => {
    const [here, elsewhere] = [await project('here'), await project('elsewhere')]
    const board = miniapp(here, 'board')
    const [mine, child, other] = [await session(here), await session(here), await session(elsewhere)]
    expect((await rows(board)).map((r) => r.id).sort()).toEqual([mine.id, child.id].sort())
    const row = (await rows(board)).find((r) => r.id === mine.id)!
    expect(row).toMatchObject({ askedBy: null, machine: null, look: 'finished', needsAnswer: false, pr: null, merged: false, asksPerson: false, project: 'here' })
    const [own, foreign] = [await session(here, mine.id), await session(here, other.id)]
    const startedBy = Object.fromEntries((await rows(board)).map((r) => [r.id, r.askedBy]))
    expect([startedBy[own.id], startedBy[foreign.id]]).toEqual([mine.id, null])
    expect(JSON.stringify(await rows(board))).not.toContain(other.id)
  })

  it('says a session waits on a card it opened at rest (#3328)', { timeout: 30_000 * SLOW }, async () => {
    const here = await project('here')
    const board = miniapp(here, 'board')
    const s = await session(here)
    mgr.events.onEvent({ type: 'approval_request', sessionId: s.id, requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: '/' } })
    expect(mgr.table.sessionInfo(s.id)?.state).toBe('idle')
    expect((await rows(board))[0]).toMatchObject({ id: s.id, state: 'waiting_approval', needsAnswer: true })
  })

  it('says a session asks the person while its ask waits, and not after the answer', { timeout: 30_000 * SLOW }, async () => {
    const here = await project('here')
    const board = miniapp(here, 'board')
    const s = await session(here)
    const { id } = await mgr.mail.view.hooks.get().mail!.send(s.id, { to: 'person', text: 'Which color?', needsReply: true })
    expect((await rows(board))[0]).toMatchObject({ id: s.id, asksPerson: true })
    await mgr.mail.view.hooks.get().mail!.handled(s.id, id)
    expect((await rows(board))[0]).toMatchObject({ id: s.id, asksPerson: false })
  })

  it("reads a session's conversation and a project's git, and finds neither for a project it is not used in", { timeout: 30_000 * SLOW }, async () => {
    const [here, elsewhere] = [await project('here'), await project('elsewhere')]
    const board = miniapp(here, 'board')
    const [mine, other] = [await session(here), await session(elsewhere)]
    say(mine, 'the plan is ready')
    const talk = (await board.call('read', { uri: `centralu://sessions/${mine.id}/transcript` })).data.messages as { payload: { text?: string } }[]
    expect(talk.map((m) => m.payload.text)).toContain('the plan is ready')
    files.writeFileSync(join(here.path, 'new.txt'), 'x')
    expect((await board.call('read', { uri: `centralu://git/${here.id}` })).data).toMatchObject({ isRepo: true, branch: 'main' })
    for (const uri of [`centralu://sessions/${other.id}/transcript`, `centralu://git/${elsewhere.id}`, 'centralu://sessions/none/transcript']) {
      expect(await board.call('read', { uri }), uri).toMatchObject({ ok: false })
    }
    const listed = (await board.call('list')).data.resources as { uri: string; name: string }[]
    expect(listed.map((r) => [r.uri, r.name])).toEqual([['centralu://sessions', 'sessions'], [`centralu://git/${here.id}`, 'here']])
  })

  it('follows the "Used in" list of a root mini app, and says so to the one whose list changed', { timeout: 40_000 * SLOW }, async () => {
    const [here, elsewhere] = [await project('here'), await project('elsewhere')]
    const board = miniapp(here, 'board', 'modern', 'root')
    const near = miniapp(here, 'near')
    const other = await session(elsewhere)
    for (const a of [board, near]) expect(await a.call('subscribe', { uri: 'centralu://sessions' })).toMatchObject({ ok: true })
    expect(await rows(board)).toEqual([])
    miniapps.usedIn.write({ projectId: here.id, appId: board.id, root: true }, [here.id, elsewhere.id])
    await eventually(() => board.updates().includes('centralu://sessions'))
    expect((await rows(board)).map((r) => r.id)).toEqual([other.id])
    expect((await board.call('read', { uri: `centralu://sessions/${other.id}/transcript` })).ok).toBe(true)
    expect(near.updates()).toEqual([])
    miniapps.usedIn.write({ projectId: here.id, appId: board.id, root: true }, [here.id])
    expect(await rows(board)).toEqual([])
  })

  it('reads the git state of a project a root mini app is used in only while that project is trusted', { timeout: 30_000 * SLOW }, async () => {
    const [here, elsewhere] = [await project('here'), await project('elsewhere')]
    const board = miniapp(here, 'board', 'modern', 'root')
    miniapps.usedIn.write({ projectId: here.id, appId: board.id, root: true }, [here.id, elsewhere.id])
    const read = () => board.call('read', { uri: `centralu://git/${elsewhere.id}` })
    expect((await read()).data).toMatchObject({ isRepo: true })
    await mgr.projects.registry.setProjectTrusted(elsewhere.id, false)
    expect(await read()).toMatchObject({ ok: false })
  })

  it('leaves an archived session out', { timeout: 30_000 * SLOW }, async () => {
    const here = await project('here')
    const board = miniapp(here, 'board')
    const [kept, gone] = [await session(here), await session(here)]
    await board.call('subscribe', { uri: 'centralu://sessions' })
    await mgr.archive.trash.trashSession(gone.id)
    await eventually(() => board.updates().length === 1)
    hear({ type: 'session_deleted', sessionId: gone.id })
    await eventually(() => board.updates().length === 2)
    expect((await rows(board)).map((r) => r.id)).toEqual([kept.id])
    expect(await board.call('read', { uri: `centralu://sessions/${gone.id}/transcript` })).toMatchObject({ ok: false })
  })
})

describe.each(['modern', 'legacy'] as const)('a change reaches a subscribed mini app (%s)', (era) => {
  it('tells the resource that changed, together, and only to the mini app used in that project', { timeout: 40_000 * SLOW }, async () => {
    const [here, elsewhere] = [await project('here'), await project('elsewhere')]
    const [board, far] = [miniapp(here, 'board', era), miniapp(elsewhere, 'far', era)]
    const s = await session(here)
    const talk = `centralu://sessions/${s.id}/transcript`
    for (const a of [board, far]) for (const uri of ['centralu://sessions', talk]) expect(await a.call('subscribe', { uri })).toMatchObject({ ok: true })
    await eventually(async () => {
      say(s, 'word ')
      return board.updates().includes(talk)
    })
    const before = board.updates().filter((u) => u === talk).length
    for (let i = 0; i < 50; i++) say(s, `word ${i} `)
    mgr.sessionSettings.rename(s.id, 'a new name')
    await eventually(() => board.updates().includes('centralu://sessions'))
    expect(board.updates().filter((u) => u === talk).length - before).toBeLessThanOrEqual(2)
    expect((await rows(board))[0]!.name).toBe('a new name')
    expect(far.updates()).toEqual([])
    expect(board.updates().filter((u) => u.startsWith('centralu://git/'))).toEqual([])
  })
})

const BOARD_SERVER = `import { McpServer, serveStdio, z, centralu } from './runtime/centralu-app-runtime.mjs'
const names = []
const reread = async () => void names.push((await centralu.read('centralu://sessions')).sessions.map((s) => s.name))
const stop = await centralu.subscribe('centralu://sessions', reread)
await reread()
serveStdio(() => {
  const server = new McpServer({ name: 'watcher', version: '0' }, { capabilities: { tools: {} } })
  const say = (t) => ({ content: [{ type: 'text', text: JSON.stringify(t) }] })
  centralu.tool(server, 'seen', { description: 'Seen' }, async () => say(names))
  centralu.tool(server, 'stop', { description: 'Stop' }, async () => say(await stop() ?? null))
  centralu.tool(server, 'none', { description: 'None' }, async () => say(await centralu.read('centralu://sessions/none/transcript')))
  return server
})
`

describe('the helpers a mini app author has', () => {
  it('read a resource, hear its changes while they run, and stop on request', { timeout: 40_000 * SLOW }, async () => {
    const here = await project('here')
    const dir = join(here.path, ...PROJECT_MINIAPPS, 'watcher')
    files.mkdirSync(join(here.path, ...PROJECT_MINIAPPS), { recursive: true })
    scaffoldMiniapp(miniappTemplateDir(), dir, { id: 'watcher', name: 'watcher', description: 'watches the sessions' })
    files.writeFileSync(join(dir, 'server.mjs'), BOARD_SERVER)
    miniapps.externalApps.refresh()
    const call = async (tool: string) => {
      const { result } = await miniapps.externalApps.call({ projectId: here.id, appId: 'watcher' }, tool, {}, { kind: 'view' })
      return { failed: result?.isError === true, text: result!.content.map((c) => (c.type === 'text' ? c.text : '')).join('') }
    }
    const seen = async () => JSON.parse((await call('seen')).text) as string[][]
    const s = await session(here)
    expect((await seen())[0]).toEqual([s.name])
    mgr.sessionSettings.rename(s.id, 'renamed')
    await eventually(async () => (await seen()).at(-1)?.[0] === 'renamed')
    expect(await call('none')).toMatchObject({ failed: true, text: expect.stringMatching(/refused resources\/read/) as string })
    await call('stop')
    const heard = (await seen()).length
    const board = miniapp(here, 'board')
    await board.call('subscribe', { uri: 'centralu://sessions' })
    mgr.sessionSettings.rename(s.id, 'renamed again')
    await eventually(() => board.updates().includes('centralu://sessions'))
    expect((await seen()).length).toBe(heard)
  })
})
