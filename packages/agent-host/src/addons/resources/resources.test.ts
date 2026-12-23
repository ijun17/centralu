import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { NormalizedEvent, SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../../adapters/contract.js'
import { FIXTURE_APP, CapturingAdapter } from '../../apps/session-apps.test-helpers.js'
import { PROJECT_APPS, plantApp } from '../../apps/external/test-helpers.js'
import { Store } from '../../dev-services/store.js'
import { runGit } from '../../dev-services/git-exec.js'
import { createRpcHandler } from '../../rpc.js'
import { wireHostMail } from '../../sessions/host-mail.test-helpers.js'
import { testHost, type TestHost } from '../../test-host.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { realOs } from '../../os/real.js'
import { SLOW, eventually } from '../../../../../tooling/test-timing.js'

const { files, paths } = realOs()
const join = paths.path.join

let root: string
let store: Store
let mgr: TestHost
let apps: ReturnType<TestHost['appsModule']['runtime']>
let rpc: ReturnType<typeof createRpcHandler>
let hear: (e: NormalizedEvent) => void

type Row = Record<string, unknown> & { id: string }

async function project(name: string): Promise<{ id: string; path: string }> {
  const path = join(root, name)
  files.mkdirSync(path)
  await runGit(path, ['init', '-q', '-b', 'main'])
  const { id } = (await rpc('projects.add', { path })) as { id: string }
  await rpc('projects.setTrusted', { projectId: id, trusted: true })
  return { id, path }
}

function addon(p: { id: string; path: string }, id: string, era: 'modern' | 'legacy' = 'modern', at: 'inside' | 'root' = 'inside') {
  const log = join(root, `${id}.log`)
  const [parent, folder] = at === 'root' ? [root, paths.path.basename(p.path)] : [join(p.path, ...PROJECT_APPS), id]
  plantApp(parent, folder, { id, server: { command: process.execPath, args: [FIXTURE_APP, '--mode', 'resources', '--log', log, '--broker-era', era] } })
  apps.externalApps.refresh()
  const call = async (tool: string, args: Record<string, unknown> = {}) => {
    const out = await apps.externalApps.call({ projectId: p.id, appId: id }, tool, args, { kind: 'view' })
    return { ok: out.result !== null && !out.result.isError, data: out.result?.structuredContent as Record<string, unknown>, said: JSON.stringify(out.result?.content ?? out.error) }
  }
  const updates = (): string[] => files.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { t: string; uri: string }).filter((l) => l.t === 'updated').map((l) => l.uri)
  return { id, call, updates }
}

const session = async (p: { id: string; path: string }) => (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
const rows = async (a: ReturnType<typeof addon>) => (await a.call('read', { uri: 'centralu://sessions' })).data.sessions as Row[]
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
  apps = mgr.appsModule.runtime({
    store,
    dataRoot,
    push,
    sessions: mgr.apps,
    projects: mgr.projects.registry,
    data: mgr.appsModule.sessions,
    views: { secret: 'secret', allowedOrigins: [], hostPort: () => null, call: async () => ({}) },
  })
  hear = (e) => apps.resources.heard(e)
  rpc = createRpcHandler(mgr, adapters, { externalApps: apps.externalApps })
})
afterEach(async () => {
  await mgr.tenure.disposeAll()
  await apps.externalApps.dispose()
  await apps.views.dispose()
  store.close()
  await removeTree(root)
})

describe('what an add-on reads', () => {
  it("lists its project's sessions with what the host works out, and no other project's", { timeout: 30_000 * SLOW }, async () => {
    const [here, elsewhere] = [await project('here'), await project('elsewhere')]
    const board = addon(here, 'board')
    const [mine, child, other] = [await session(here), await session(here), await session(elsewhere)]
    expect((await rows(board)).map((r) => r.id).sort()).toEqual([mine.id, child.id].sort())
    const row = (await rows(board)).find((r) => r.id === mine.id)!
    expect(row).toMatchObject({ askedBy: null, machine: null, look: 'finished', needsAnswer: false, pr: null, merged: false, asksPerson: false, project: 'here' })
    expect(JSON.stringify(await rows(board))).not.toContain(other.id)
  })

  it('says a session asks the person while its ask waits, and not after the answer', { timeout: 30_000 * SLOW }, async () => {
    const here = await project('here')
    const board = addon(here, 'board')
    const s = await session(here)
    const { id } = await mgr.mail.view.hooks.get().mail!.send(s.id, { to: 'person', text: 'Which color?', needsReply: true })
    expect((await rows(board))[0]).toMatchObject({ id: s.id, asksPerson: true })
    await mgr.mail.view.hooks.get().mail!.handled(s.id, id)
    expect((await rows(board))[0]).toMatchObject({ id: s.id, asksPerson: false })
  })

  it("reads a session's conversation and a project's git, and finds neither for a project it is not used in", { timeout: 30_000 * SLOW }, async () => {
    const [here, elsewhere] = [await project('here'), await project('elsewhere')]
    const board = addon(here, 'board')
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

  it('follows the "Used in" list of a root add-on, and says so to the one whose list changed', { timeout: 40_000 * SLOW }, async () => {
    const [here, elsewhere] = [await project('here'), await project('elsewhere')]
    const board = addon(here, 'board', 'modern', 'root')
    const near = addon(here, 'near')
    const other = await session(elsewhere)
    for (const a of [board, near]) expect(await a.call('subscribe', { uri: 'centralu://sessions' })).toMatchObject({ ok: true })
    expect(await rows(board)).toEqual([])
    apps.usedIn.write({ projectId: here.id, appId: board.id, root: true }, [here.id, elsewhere.id])
    await eventually(() => board.updates().includes('centralu://sessions'))
    expect((await rows(board)).map((r) => r.id)).toEqual([other.id])
    expect((await board.call('read', { uri: `centralu://sessions/${other.id}/transcript` })).ok).toBe(true)
    expect(near.updates()).toEqual([])
    apps.usedIn.write({ projectId: here.id, appId: board.id, root: true }, [here.id])
    expect(await rows(board)).toEqual([])
  })

  it('leaves an archived session out', { timeout: 30_000 * SLOW }, async () => {
    const here = await project('here')
    const board = addon(here, 'board')
    const [kept, gone] = [await session(here), await session(here)]
    await rpc('agents.deleteSession', { sessionId: gone.id })
    expect((await rows(board)).map((r) => r.id)).toEqual([kept.id])
    expect(await board.call('read', { uri: `centralu://sessions/${gone.id}/transcript` })).toMatchObject({ ok: false })
  })
})

describe.each(['modern', 'legacy'] as const)('a change reaches a subscribed add-on (%s)', (era) => {
  it('tells the resource that changed, together, and only to the add-on used in that project', { timeout: 40_000 * SLOW }, async () => {
    const [here, elsewhere] = [await project('here'), await project('elsewhere')]
    const [board, far] = [addon(here, 'board', era), addon(elsewhere, 'far', era)]
    const s = await session(here)
    const talk = `centralu://sessions/${s.id}/transcript`
    for (const a of [board, far]) for (const uri of ['centralu://sessions', talk]) expect(await a.call('subscribe', { uri })).toMatchObject({ ok: true })
    await eventually(async () => {
      say(s, 'word ')
      return board.updates().includes(talk)
    })
    const before = board.updates().filter((u) => u === talk).length
    for (let i = 0; i < 50; i++) say(s, `word ${i} `)
    await rpc('sessions.rename', { sessionId: s.id, name: 'a new name' })
    await eventually(() => board.updates().includes('centralu://sessions'))
    expect(board.updates().filter((u) => u === talk).length - before).toBeLessThanOrEqual(2)
    expect((await rows(board))[0]!.name).toBe('a new name')
    expect(far.updates()).toEqual([])
    expect(board.updates().filter((u) => u.startsWith('centralu://git/'))).toEqual([])
  })
})
