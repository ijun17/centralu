import { beforeEach, afterEach, describe, expect, it } from 'vitest'
import type { AdapterCapabilities, NormalizedEvent, ProjectInfo, RpcResult, SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { realOs } from '../os/real.js'
import { createRpcHandler } from '../rpc.js'
import { testHost, type TestHost } from '../test-host.js'
import { fixtureGit, namedFolder, removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { FakeAdapter } from '../sessions/manager.test-helpers.js'
import { trustedProject } from '../sessions/trusted-project.test-helpers.js'

const { mkdirSync, renameSync, writeFileSync } = realOs().files
const { basename, join } = realOs().paths.path

let root: string
let store: Store
let adapter: FakeAdapter
let mgr: TestHost
let events: NormalizedEvent[]
let rpc: (method: string, params: unknown) => Promise<unknown>
let moved: string[]

beforeEach(() => {
  root = tempRoot('cc-folder-moved-')
  store = new Store()
  adapter = new FakeAdapter()
  events = []
  moved = []
  const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
  mgr = testHost(store, adapters, (e) => events.push(e), undefined, { worktreeRoot: join(root, 'worktrees') })
  mgr.merges.prLookup = async () => null
  const moves = (what: string) => ({ moveCwd: (from: string, to: string) => void moved.push(`${what} ${basename(from)} -> ${basename(to)}`) })
  const handler = createRpcHandler(mgr, adapters, { terminals: moves('terminals'), commands: { ...moves('commands'), stopDropped: async () => {} } } as never)
  rpc = (method, params) => handler(method, params)
})
afterEach(async () => {
  await mgr.tenure.disposeAll()
  store.close()
  await removeTree(root)
})

const session = (projectId: string, cwd: string, more: object = {}) =>
  rpc('agents.createSession', { projectId, cwd, tool: 'claude', ...more }) as Promise<SessionInfo>
const asleep = async (projectId: string, cwd: string, more: object = {}) => {
  const s = await session(projectId, cwd, more)
  store.messages.appendMessages([{ sessionId: s.id, seq: 1, role: 'assistant', kind: 'text', payload: { text: 'Done.' }, ts: 1 }])
  await mgr.processes.sleepSession(s.id)
  adapter.lastCwd = null
  return s
}
const wake = (sessionId: string) => rpc('agents.resumeSession', { sessionId }) as Promise<RpcResult<'agents.resumeSession'>>
const read = (projectId: string) => rpc('projects.gitStatus', { projectId }) as Promise<ProjectInfo>
const choose = (projectId: string, path: string) => rpc('projects.setFolder', { projectId, path }) as Promise<ProjectInfo>

const storedFolder = (id: string) => store.sessions.folders().find((f) => f.id === id)?.cwd

async function shopMoved() {
  const old = namedFolder(root, 'shop')
  const project = await trustedProject(rpc, old)
  const to = join(root, 'store')
  const move = () => renameSync(old, to)
  return { old, project, to, move }
}

describe("a project whose folder is gone (#3331)", () => {
  it('says so while it is gone and not after it is back, also when a file is in its place', async () => {
    const { old, project, to, move } = await shopMoved()
    expect((await read(project.id)).folderMissing).toBeUndefined()
    move()
    expect(await read(project.id)).toMatchObject({ folderMissing: true, git: null, path: old, trusted: true })
    writeFileSync(old, '')
    expect((await read(project.id)).folderMissing).toBe(true)
    await removeTree(old)
    renameSync(to, old)
    expect((await read(project.id)).folderMissing).toBeUndefined()
  })

  it('starts no tool in it: a new session and a wake name the folder', async () => {
    const { old, project, move } = await shopMoved()
    const s = await asleep(project.id, old)
    move()
    const woken = await wake(s.id)
    expect(woken).toMatchObject({ resumed: false, reason: `The folder ${old} was not found. It was moved, renamed or deleted` })
    expect(woken.cannotOpen).toBeUndefined()
    await expect(session(project.id, old)).rejects.toThrow(`The folder ${old} was not found`)
    expect(adapter.lastCwd).toBeNull()
  })

  it('gets the folder the person chose and keeps its trust, settings and sessions, which keep the folder they ran in', async () => {
    const { old, project, to, move } = await shopMoved()
    const commands = [{ command: 'pnpm dev' }]
    await rpc('projects.setCommands', { projectId: project.id, commands })
    const [stored, unstored, archived] = [await asleep(project.id, old), await asleep(project.id, old), await asleep(project.id, old)]
    await rpc('agents.deleteSession', { sessionId: archived.id })
    for (const s of [unstored, archived]) store.sessions.setSessionCwd(s.id, null as never)
    move()
    events.length = 0

    expect(await choose(project.id, to)).toMatchObject({ id: project.id, path: to, name: 'store', trusted: true, commands })

    for (const s of [stored, unstored]) expect(storedFolder(s.id)).toBe(old)
    expect(store.trash.trashedSession(archived.id)!.record.projectPath).toBe(old)
    expect(await rpc('projects.list', {})).toMatchObject([{ id: project.id, path: to, trusted: true, commands }])
    expect(events.map((e) => e.type)).toContain('projects_changed')
    expect(moved).toEqual(['terminals shop -> store', 'commands shop -> store'])
    expect(await wake(unstored.id)).toMatchObject({ resumed: false, cannotOpen: 'folder' })
    expect((await session(project.id, to)).projectId).toBe(project.id)
    expect(adapter.lastCwd).toBe(to)
  })

  it('keeps its trust also in a folder inside a project the person has not trusted', async () => {
    const { project, to, move } = await shopMoved()
    await rpc('projects.add', { path: root })
    move()
    expect((await choose(project.id, to)).trusted).toBe(true)
  })

  it("refuses another project's folder by its name, and what is no folder", async () => {
    const { old, project, to, move } = await shopMoved()
    const other = await trustedProject(rpc, namedFolder(root, 'notes'))
    move()
    await expect(choose(project.id, other.path)).rejects.toThrow('is already the project notes')
    await expect(choose(project.id, join(root, 'nowhere'))).rejects.toThrow('Directory not found')
    writeFileSync(join(root, 'file'), '')
    await expect(choose(project.id, join(root, 'file'))).rejects.toThrow('Directory not found')
    expect(mgr.projects.registry.cwdOf(project.id)).toBe(old)
    expect(moved).toEqual([])
    expect((await choose(project.id, to)).path).toBe(to)
  })

  it('takes its own folder under another case', async () => {
    const { project, to, move } = await shopMoved()
    move()
    const shouted = join(root, 'SHOP')
    renameSync(to, shouted)
    expect(await choose(project.id, shouted)).toMatchObject({ id: project.id, path: shouted, name: 'SHOP' })
  })

  it('leaves the rows of other projects and of worktrees, stores the new name, and tells who follows the folders', async () => {
    const { old, project, to, move } = await shopMoved()
    const notes = await trustedProject(rpc, namedFolder(root, 'notes'))
    const [other, wt] = [await asleep(notes.id, notes.path), await asleep(project.id, old)]
    store.sessions.setSessionCwd(other.id, null as never)
    store.sessions.upsertSession({ ...wt, worktree: { path: join(root, 'wt'), branch: 'b' } })
    store.sessions.setSessionCwd(wt.id, null as never)
    move()
    let told = 0
    const stop = store.projectRoots.onChanged(() => void told++)
    await choose(project.id, to)
    await eventually(() => told > 0)
    stop()
    expect([other, wt].map((s) => storedFolder(s.id))).toEqual([null, null])
    expect(store.projects.listProjects().map((p) => p.name).sort()).toEqual(['notes', 'store'])
  })

  it('ends in the last of two folders chosen at once, with everything that follows it', async () => {
    const { project, to, move } = await shopMoved()
    const second = namedFolder(root, 'second')
    move()
    await Promise.all([choose(project.id, to), choose(project.id, second)])
    expect(mgr.projects.registry.cwdOf(project.id)).toBe(second)
    expect(moved).toEqual(['terminals shop -> store', 'commands shop -> store', 'terminals store -> second', 'commands store -> second'])
  })

  it('follows changes in the new folder, not in the old one', async () => {
    const { old, project, to, move } = await shopMoved()
    mgr.projects.files.watchDirs(project.id, [''])
    move()
    await choose(project.id, to)
    expect(mgr.projects.files.watchedDirCount(project.id)).toBe(0)
    mkdirSync(old)
    mgr.projects.files.watchDirs(project.id, [''])
    events.length = 0
    writeFileSync(join(to, 'new.txt'), '')
    await eventually(() => events.some((e) => e.type === 'fs_changed' && e.projectId === project.id))
  })
})

describe('a project that gets another folder while its own is there (#3383)', () => {
  const chosen = async () => {
    const { old, project } = await shopMoved()
    return { old, project, to: namedFolder(root, 'store') }
  }

  it('leaves the sessions of the old folder there, running and asleep, and starts the next one in the new', async () => {
    const { old, project, to } = await chosen()
    await rpc('projects.setCommands', { projectId: project.id, commands: [{ command: 'pnpm dev' }] })
    const sleeping = await asleep(project.id, old)
    const running = await session(project.id, old)

    expect(await choose(project.id, to)).toMatchObject({ path: to, name: 'store', trusted: true, commands: [{ command: 'pnpm dev' }] })

    expect(await rpc('sessions.list', {})).toContainEqual(expect.objectContaining({ id: running.id, live: true }))
    expect(moved).toEqual(['terminals shop -> store', 'commands shop -> store'])
    adapter.lastCwd = null
    expect((await wake(sleeping.id)).resumed).toBe(true)
    expect(adapter.lastCwd).toBe(old)
    await session(project.id, to)
    expect(adapter.lastCwd).toBe(to)
  })

  it('stays untrusted when it was not trusted', async () => {
    const project = (await rpc('projects.add', { path: namedFolder(root, 'shop') })) as ProjectInfo
    expect((await choose(project.id, namedFolder(root, 'store'))).trusted).toBe(false)
  })

  it('takes a folder inside the old one, one above it, and its first folder again', async () => {
    const { old, project } = await chosen()
    const s = await asleep(project.id, old)
    const inside = join(old, 'web')
    mkdirSync(inside)
    for (const next of [inside, root, old]) expect((await choose(project.id, next)).path).toBe(next)
    expect((await wake(s.id)).resumed).toBe(true)
    expect(adapter.lastCwd).toBe(old)
  })

  it('still follows changes when its own folder is chosen again', async () => {
    const { old, project } = await chosen()
    mgr.projects.files.watchDirs(project.id, [''])
    await choose(project.id, old)
    expect(mgr.projects.files.watchedDirCount(project.id)).toBe(1)
  })
})

describe('the worktrees of a project that got another folder (#3331)', () => {
  const repo = (path: string) => {
    fixtureGit(path, ['init', '-q', '-b', 'main'])
    fixtureGit(path, ['commit', '-q', '--allow-empty', '-m', 'first'])
  }

  it('take a commit again, and their sessions wake in them', async () => {
    const { old, project, to, move } = await shopMoved()
    repo(old)
    const s = await asleep(project.id, old, { worktree: true })
    const worktree = s.worktree!.path
    move()
    const commit = () => fixtureGit(worktree, ['commit', '-q', '--allow-empty', '-m', 'second'])
    expect(commit).toThrow()
    await choose(project.id, to)
    commit()
    expect(await wake(s.id)).toMatchObject({ resumed: true })
    expect(adapter.lastCwd).toBe(worktree)
  })

  it('take a commit again also when no session of the project runs in one', async () => {
    const { old, project, to, move } = await shopMoved()
    repo(old)
    const mine = join(root, 'mine')
    fixtureGit(old, ['worktree', 'add', '-q', '-b', 'mine', mine])
    move()
    await choose(project.id, to)
    fixtureGit(mine, ['commit', '-q', '--allow-empty', '-m', 'second'])
  })

  it('stay as they are when the folder chosen is another repository, or none; the choice stands', async () => {
    const { old, project, to, move } = await shopMoved()
    repo(old)
    const s = await asleep(project.id, old, { worktree: true })
    const other = namedFolder(root, 'other')
    repo(other)
    move()
    expect((await choose(project.id, other)).path).toBe(other)
    expect(fixtureGit(other, ['worktree', 'list']).trim().split('\n')).toHaveLength(1)
    expect(() => fixtureGit(s.worktree!.path, ['status'])).toThrow()
    fixtureGit(to, ['worktree', 'repair'])
    fixtureGit(s.worktree!.path, ['status'])

    await removeTree(other)
    const plain = namedFolder(root, 'plain')
    expect(await choose(project.id, plain)).toMatchObject({ path: plain, git: null })
  })

  it('stay with the old folder when the new one is a copy of it', async () => {
    const { old, project } = await shopMoved()
    repo(old)
    const worktree = (await asleep(project.id, old, { worktree: true })).worktree!.path
    const copy = join(root, 'copy')
    await realOs().files.promises.cp(old, copy, { recursive: true })
    await choose(project.id, copy)
    fixtureGit(worktree, ['commit', '-q', '--allow-empty', '-m', 'second'])
    const head = fixtureGit(worktree, ['rev-parse', 'HEAD']).trim()
    expect(fixtureGit(old, ['cat-file', '-t', head]).trim()).toBe('commit')
    expect(() => fixtureGit(copy, ['cat-file', '-t', head])).toThrow()
  })

  it("leave another project's worktrees to it when a copy of its folder is chosen", async () => {
    const { old, project, move } = await shopMoved()
    repo(old)
    await asleep(project.id, old, { worktree: true })
    const notes = await trustedProject(rpc, namedFolder(root, 'notes'))
    repo(notes.path)
    const s = await asleep(notes.id, notes.path, { worktree: true })
    const copy = join(root, 'copy')
    await realOs().files.promises.cp(notes.path, copy, { recursive: true })
    move()
    await choose(project.id, copy)
    fixtureGit(s.worktree!.path, ['commit', '-q', '--allow-empty', '-m', 'second'])
    const head = fixtureGit(s.worktree!.path, ['rev-parse', 'HEAD']).trim()
    expect(fixtureGit(notes.path, ['cat-file', '-t', head]).trim()).toBe('commit')
    expect(() => fixtureGit(copy, ['cat-file', '-t', head])).toThrow()
  })

  it('name the folder when one is asked for while the folder is gone', async () => {
    const { old, project, move } = await shopMoved()
    repo(old)
    move()
    await expect(session(project.id, old, { worktree: true })).rejects.toThrow(`The folder ${old} was not found`)
  })

  it('say so when the worktree itself is gone, and hold no answer for a session that only failed to start', async () => {
    const { old, project } = await shopMoved()
    repo(old)
    const s = await asleep(project.id, old, { worktree: true })
    adapter.failCreate = 'the tool stopped'
    expect(await wake(s.id)).toEqual({ session: expect.anything(), resumed: false, reason: 'the tool stopped' })
    adapter.failCreate = null
    await removeTree(s.worktree!.path)
    expect(await wake(s.id)).toMatchObject({ resumed: false, cannotOpen: 'folder' })
  })
})

describe('a conversation that can never be opened again (#3363)', () => {
  const cannotOpen = async (id: string) => {
    const r = await wake(id)
    expect(r.resumed).toBe(false)
    return r.cannotOpen
  }

  it('is told apart from a failure that may pass', async () => {
    const { old, project } = await shopMoved()
    const s = await asleep(project.id, old)
    adapter.failCreate = Object.assign(new Error('gone'), { code: 'conversation_gone' })
    expect(await cannotOpen(s.id)).toBe('conversation')
    expect((await rpc('agents.restartSession', { sessionId: s.id }))).toMatchObject({ resumed: false, cannotOpen: 'conversation' })
    adapter.failCreate = Object.assign(new Error('open elsewhere'), { code: 'conversation_locked' })
    expect(await cannotOpen(s.id)).toBeUndefined()
    adapter.failCreate = null

    store.sessions.upsertSession({ ...s, live: false, externalId: null })
    const again = testHost(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), () => {})
    expect(await again.processes.resumeSession(s.id)).toMatchObject({ cannotOpen: 'conversation', reason: expect.stringMatching(/Lost this session's resume id/) })
  })

  it('is one of a tool this build does not run, or that reopens none', async () => {
    const { old, project } = await shopMoved()
    const s = await asleep(project.id, old)
    const none = testHost(store, new Map<ToolName, AgentAdapter>(), () => {})
    expect((await none.processes.resumeSession(s.id)).cannotOpen).toBe('conversation')
    class OneWay extends FakeAdapter {
      override readonly capabilities: AdapterCapabilities = { ...new FakeAdapter().capabilities, resume: false }
    }
    const oneWay = testHost(store, new Map<ToolName, AgentAdapter>([['claude', new OneWay()]]), () => {})
    expect((await oneWay.processes.resumeSession(s.id)).cannotOpen).toBe('conversation')
  })
})
